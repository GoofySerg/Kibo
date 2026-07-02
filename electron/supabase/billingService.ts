import { getSupabaseClient } from "./supabaseClient";
import { logger } from "../logger";

// Billing + usage bridge for the main process. Everything here runs in main; the
// renderer only ever sees the derived UsageState (never tokens or Stripe keys).
//
// Two OpenAI paths exist (see electron/main.ts callOpenAIInput):
//   • Personal key present → app calls OpenAI directly, UNMETERED.
//   • No personal key      → app calls the openai-proxy Edge Function, which
//                            enforces the monthly gate and counts "generate" calls.

export type AccountTier = "free" | "pro" | "team";

export type UsageState = {
  tier: AccountTier;
  status: string | null;
  // null = unlimited (either an unlimited tier, or the user is on their own key).
  limit: number | null;
  used: number;
  // null when unlimited/unmetered.
  remaining: number | null;
  periodEnd: string | null;
  unlimited: boolean;
  // false when the user supplies their own API key (their usage is not metered).
  metered: boolean;
};

// Thrown when the hosted proxy rejects a generate because the user is at their
// monthly cap. Carries the usage snapshot so the UI can render the paywall.
export class LimitReachedError extends Error {
  readonly usage: UsageState | null;
  constructor(message: string, usage: UsageState | null) {
    super(message);
    this.name = "LimitReachedError";
    this.usage = usage;
  }
}

type RawUsageRow = {
  tier?: AccountTier;
  status?: string | null;
  monthly_limit?: number | null;
  used?: number | null;
  remaining?: number | null;
  period_end?: string | null;
};

type ProxyUsage = {
  tier?: AccountTier;
  used?: number | null;
  limit?: number | null;
  remaining?: number | null;
  periodEnd?: string | null;
};

function rowToUsage(row: RawUsageRow | null, hasPersonalKey: boolean): UsageState | null {
  if (!row) return null;
  // A user on their own key is never metered, regardless of tier limits.
  const limit = hasPersonalKey ? null : row.monthly_limit ?? null;
  return {
    tier: row.tier ?? "free",
    status: row.status ?? null,
    limit,
    used: row.used ?? 0,
    remaining: hasPersonalKey ? null : row.remaining ?? null,
    periodEnd: row.period_end ?? null,
    unlimited: limit === null,
    metered: !hasPersonalKey,
  };
}

// Reads the signed-in user's current-period usage for the UI. Returns null when
// accounts are not configured or nobody is signed in (the app falls back to local
// behaviour in those cases).
export async function getUsageState(hasPersonalKey: boolean): Promise<UsageState | null> {
  const supabase = getSupabaseClient();
  if (!supabase) return null;

  try {
    const {
      data: { session }
    } = await supabase.auth.getSession();
    if (!session) return null;

    const { data, error } = await supabase.rpc("get_request_state");
    if (error) {
      logger.warn(`[kibo-billing] get_request_state failed: ${error.message}`);
      return null;
    }
    const row = (Array.isArray(data) ? data[0] : data) as RawUsageRow | null;
    return rowToUsage(row, hasPersonalKey);
  } catch (error) {
    logger.warn(`[kibo-billing] getUsageState error: ${(error as Error).message}`);
    return null;
  }
}

async function invokeForUrl(fnName: string): Promise<string> {
  const supabase = getSupabaseClient();
  if (!supabase) throw new Error("Accounts are not configured on this build.");

  const { data, error } = await supabase.functions.invoke(fnName, { body: {} });
  if (error) {
    const info = await readFunctionError(error);
    throw new Error(info.message);
  }
  const url = (data as { url?: string } | null)?.url;
  if (!url) {
    throw new Error((data as { error?: string } | null)?.error || "No checkout URL returned.");
  }
  return url;
}

// Returns the Stripe Checkout URL for the monthly plan. The IPC layer opens it in
// the system browser.
export function createCheckoutUrl(): Promise<string> {
  return invokeForUrl("create-checkout-session");
}

// Returns the Stripe Customer Portal URL for managing/cancelling the subscription.
export function createPortalUrl(): Promise<string> {
  return invokeForUrl("create-portal-session");
}

export type ProxyArgs = {
  kind: "generate" | "assist";
  input: unknown;
  instructions?: string;
  maxOutputTokens: number;
  reasoning: boolean;
};

export type ProxyResult = {
  data: unknown;
  usage: UsageState | null;
};

// Calls the hosted openai-proxy Edge Function for users without a personal key.
// Throws LimitReachedError when the monthly cap is hit so the caller can surface
// the paywall instead of an offline fallback.
export async function callOpenAIProxy(args: ProxyArgs): Promise<ProxyResult> {
  const supabase = getSupabaseClient();
  // No client / no session → behave like "no key" so the app uses offline replies.
  if (!supabase) throw new Error("NO_API_KEY");
  const {
    data: { session }
  } = await supabase.auth.getSession();
  if (!session) throw new Error("NO_API_KEY");

  const { data, error } = await supabase.functions.invoke("openai-proxy", { body: args });

  if (error) {
    const info = await readFunctionError(error);
    if (info.body?.code === "LIMIT_REACHED") {
      throw new LimitReachedError(
        info.body.error || "Monthly request limit reached.",
        proxyUsageToState(info.body.usage)
      );
    }
    throw new Error(info.message);
  }

  const result = data as { data?: unknown; usage?: ProxyUsage } | null;
  return {
    data: result?.data,
    usage: proxyUsageToState(result?.usage)
  };
}

function proxyUsageToState(usage: ProxyUsage | null | undefined): UsageState | null {
  if (!usage) return null;
  const limit = usage.limit ?? null;
  return {
    tier: usage.tier ?? "free",
    status: null,
    limit,
    used: usage.used ?? 0,
    remaining: usage.remaining ?? null,
    periodEnd: usage.periodEnd ?? null,
    unlimited: limit === null,
    metered: true
  };
}

// supabase-js surfaces a non-2xx response as a FunctionsHttpError whose default
// message is opaque ("Edge Function returned a non-2xx status code") and whose
// `context` is the raw Response. We read the body — JSON for our structured
// errors, otherwise raw text (e.g. a function boot error or a 404) — and include
// the HTTP status, so the real cause is visible instead of the wrapper message.
type FunctionsErrorLike = { context?: Response; message?: string };

type FunctionErrorInfo = {
  status: number | null;
  body: { code?: string; error?: string; usage?: ProxyUsage } | null;
  message: string;
};

async function readFunctionError(error: unknown): Promise<FunctionErrorInfo> {
  const err = error as FunctionsErrorLike;
  const fallback = err.message || "Edge Function call failed.";
  const context = err.context;

  if (!context || typeof context.text !== "function") {
    return { status: null, body: null, message: fallback };
  }

  const status = typeof context.status === "number" ? context.status : null;

  let text = "";
  try {
    text = await context.text();
  } catch {
    return { status, body: null, message: withStatus(fallback, status) };
  }

  let body: FunctionErrorInfo["body"] = null;
  try {
    body = JSON.parse(text) as FunctionErrorInfo["body"];
  } catch {
    body = null;
  }

  const detail = body?.error || (text.trim() ? text.trim().slice(0, 300) : fallback);
  return { status, body, message: withStatus(detail, status) };
}

function withStatus(message: string, status: number | null): string {
  return status ? `${message} (HTTP ${status})` : message;
}
