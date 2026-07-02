import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

export type AccountTier = "free" | "pro" | "team";

export type AccountState = {
  configured: boolean;
  user: { id: string; email: string | null } | null;
  tier: AccountTier;
  status: string | null;
  fullName: string | null;
};

type AuthResult = { ok: boolean; error?: string; needsConfirmation?: boolean };

// The preload-exposed bridge. Mirrors electron/authIpc.ts; tokens are never part
// of this surface.
type AuthBridge = {
  getState: () => Promise<AccountState>;
  signUp: (email: string, password: string) => Promise<AuthResult>;
  signIn: (email: string, password: string) => Promise<AuthResult>;
  signOut: () => Promise<AuthResult>;
  onState: (callback: (state: AccountState) => void) => () => void;
};

declare global {
  interface Window {
    kiboAuth: AuthBridge;
  }
}

type AuthContextValue = {
  state: AccountState;
  loading: boolean;
  error: string | null;
  signIn: AuthBridge["signIn"];
  signUp: AuthBridge["signUp"];
  signOut: () => Promise<void>;
  refresh: () => Promise<void>;
};

// Hard ceiling on the initial session check so the UI can never sit on the
// loading state indefinitely, even if the IPC bridge stalls.
const SESSION_CHECK_TIMEOUT_MS = 10000;

const FALLBACK_STATE: AccountState = {
  configured: false,
  user: null,
  tier: "free",
  status: null,
  fullName: null
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AccountState>(FALLBACK_STATE);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setError(null);
      setState(await window.kiboAuth.getState());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load your account.");
      setState({ ...FALLBACK_STATE, configured: true });
    }
  }, []);

  useEffect(() => {
    let active = true;

    // Defensive: if the preload bridge failed to load, there is no auth surface to
    // query — surface that instead of throwing inside the effect.
    if (!window.kiboAuth) {
      setError("Account service is unavailable.");
      setLoading(false);
      return;
    }

    // Watchdog guarantees loading resolves even if getState() never settles.
    const watchdog = setTimeout(() => {
      if (active) {
        setError("Session check timed out. Please try again.");
        setLoading(false);
      }
    }, SESSION_CHECK_TIMEOUT_MS);

    // Session restore: ask the main process for the current account on mount.
    window.kiboAuth
      .getState()
      .then((next) => {
        if (active) {
          setState(next);
          setError(null);
        }
      })
      .catch((err: unknown) => {
        if (active) {
          setError(err instanceof Error ? err.message : "Could not load your account.");
          setState({ ...FALLBACK_STATE, configured: true });
        }
      })
      .finally(() => {
        if (active) {
          clearTimeout(watchdog);
          setLoading(false);
        }
      });

    // Live updates pushed from main on sign-in / sign-out / token refresh.
    const unsubscribe = window.kiboAuth.onState((next) => {
      if (active) {
        setState(next);
      }
    });

    return () => {
      active = false;
      clearTimeout(watchdog);
      unsubscribe();
    };
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      state,
      loading,
      error,
      signIn: (email, password) => window.kiboAuth.signIn(email, password),
      signUp: (email, password) => window.kiboAuth.signUp(email, password),
      signOut: async () => {
        await window.kiboAuth.signOut();
        await refresh();
      },
      refresh
    }),
    [state, loading, error, refresh]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return ctx;
}
