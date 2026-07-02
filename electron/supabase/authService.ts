import { getSupabaseClient, isSupabaseConfigured } from "./supabaseClient";
import { logger } from "../logger";

export type AccountTier = "free" | "pro" | "team";
export type PublicUser = { id: string; email: string | null };

// Renderer-safe projection of the account. Deliberately excludes access/refresh
// tokens — those never leave the main process.
export type AccountState = {
  configured: boolean;
  user: PublicUser | null;
  tier: AccountTier;
  status: string | null;
  fullName: string | null;
};

export type AuthResult = { ok: boolean; error?: string; needsConfirmation?: boolean };

function defaultState(): AccountState {
  return { configured: isSupabaseConfigured(), user: null, tier: "free", status: null, fullName: null };
}

// A session check must never be able to wedge the UI. Supabase calls (token
// validation, token refresh, table reads) all hit the network with no built-in
// ceiling, so we race every one against a timeout and treat a stall as "no
// session available right now" rather than letting the IPC promise hang forever.
const STATE_TIMEOUT_MS = 8000;

function withTimeout<T>(promise: PromiseLike<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    Promise.resolve(promise),
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
    )
  ]);
}

export async function getAccountState(): Promise<AccountState> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return defaultState();
  }

  try {
    // getSession() reads the locally persisted session (kept current by
    // autoRefreshToken) instead of forcing a network round-trip on every call. It
    // also holds the auth lock only briefly, which keeps this frequently-invoked
    // getter responsive.
    const {
      data: { session },
      error
    } = await withTimeout(supabase.auth.getSession(), STATE_TIMEOUT_MS, "auth.getSession");
    const user = session?.user ?? null;

    if (error || !user) {
      // A missing/expired session is the normal logged-out case — only log when
      // it's something other than the expected "no session" signal.
      if (error && error.name !== "AuthSessionMissingError") {
        logger.warn(`[kibo-auth] getUser returned an error: ${error.message}`);
      }
      return { ...defaultState(), configured: true };
    }

    let tier: AccountTier = "free";
    let status: string | null = "active";
    let fullName: string | null = null;

    // Profile/subscription are secondary: failing to load them must not block the
    // signed-in state from rendering, so they get their own guarded scope.
    try {
      const { data: sub } = await withTimeout(
        supabase.from("subscriptions").select("tier,status").eq("user_id", user.id).maybeSingle(),
        STATE_TIMEOUT_MS,
        "subscriptions.select"
      );
      if (sub) {
        tier = (sub.tier as AccountTier) ?? "free";
        status = (sub.status as string) ?? null;
      }

      const { data: profile } = await withTimeout(
        supabase.from("profiles").select("full_name").eq("id", user.id).maybeSingle(),
        STATE_TIMEOUT_MS,
        "profiles.select"
      );
      if (profile) {
        fullName = (profile.full_name as string | null) ?? null;
      }
    } catch (profileError) {
      logger.warn(
        `[kibo-auth] could not load profile/subscription: ${(profileError as Error).message}`
      );
    }

    return { configured: true, user: { id: user.id, email: user.email ?? null }, tier, status, fullName };
  } catch (error) {
    // Never reject across IPC — the renderer can't recover a rejected getState()
    // mid-restore. Resolve to a safe "configured but signed out" state instead.
    logger.warn(`[kibo-auth] getAccountState failed: ${(error as Error).message}`);
    return { ...defaultState(), configured: true };
  }
}

export async function signUp(email: string, password: string): Promise<AuthResult> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return { ok: false, error: "Accounts are not configured on this build." };
  }
  const { data, error } = await supabase.auth.signUp({ email: email.trim(), password });
  if (error) {
    return { ok: false, error: error.message };
  }
  // When email confirmation is enabled, signUp returns no session.
  return { ok: true, needsConfirmation: !data.session };
}

export async function signInWithPassword(email: string, password: string): Promise<AuthResult> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return { ok: false, error: "Accounts are not configured on this build." };
  }
  const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
  return error ? { ok: false, error: error.message } : { ok: true };
}

export async function signOut(): Promise<AuthResult> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return { ok: false, error: "Accounts are not configured on this build." };
  }
  const { error } = await supabase.auth.signOut();
  return error ? { ok: false, error: error.message } : { ok: true };
}

// Notifies the caller on any auth state change (sign-in, sign-out, token refresh)
// so the main process can push a fresh AccountState to the renderer.
export function onAuthChange(callback: () => void): void {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return;
  }
  supabase.auth.onAuthStateChange(() => callback());
}
