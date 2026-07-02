import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode
} from "react";
import { useAuth } from "../auth/AuthContext";

// Renderer-side mirror of electron/supabase/billingService.ts UsageState. Tokens
// and Stripe keys never reach here — only this derived snapshot does.
export type UsageState = {
  tier: "free" | "pro" | "team";
  status: string | null;
  limit: number | null; // null = unlimited
  used: number;
  remaining: number | null; // null = unlimited/unmetered
  periodEnd: string | null;
  unlimited: boolean;
  metered: boolean; // false when the user is on their own API key
};

type ActionResult = { ok: boolean; value?: true; error?: string };

// Preload-exposed bridge (electron/preload.ts → window.kiboBilling).
type BillingBridge = {
  getUsage: () => Promise<UsageState | null>;
  checkout: () => Promise<ActionResult>;
  portal: () => Promise<ActionResult>;
  onUsage: (callback: (usage: UsageState | null) => void) => () => void;
};

declare global {
  interface Window {
    kiboBilling: BillingBridge;
  }
}

type BillingContextValue = {
  usage: UsageState | null;
  loading: boolean;
  busy: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  upgrade: () => Promise<void>;
  manage: () => Promise<void>;
  applyUsage: (usage: UsageState | null) => void;
};

const BillingContext = createContext<BillingContextValue | null>(null);

export function BillingProvider({ children }: { children: ReactNode }) {
  const { state: account } = useAuth();
  const [usage, setUsage] = useState<UsageState | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!window.kiboBilling) return;
    setLoading(true);
    try {
      setUsage(await window.kiboBilling.getUsage());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load usage.");
    } finally {
      setLoading(false);
    }
  }, []);

  // Refetch whenever the signed-in user or tier changes (sign-in/out, upgrade).
  useEffect(() => {
    if (account.user) {
      void refresh();
    } else {
      setUsage(null);
    }
  }, [account.user?.id, account.tier, refresh]);

  // Live pushes from the main process after a generate or a post-checkout return.
  useEffect(() => {
    if (!window.kiboBilling) return;
    return window.kiboBilling.onUsage((next) => setUsage(next));
  }, []);

  const upgrade = useCallback(async () => {
    if (!window.kiboBilling) return;
    setBusy(true);
    setError(null);
    try {
      const result = await window.kiboBilling.checkout();
      if (!result.ok) {
        setError(result.error || "Could not start checkout.");
      }
    } finally {
      setBusy(false);
    }
  }, []);

  const manage = useCallback(async () => {
    if (!window.kiboBilling) return;
    setBusy(true);
    setError(null);
    try {
      const result = await window.kiboBilling.portal();
      if (!result.ok) {
        setError(result.error || "Could not open the billing portal.");
      }
    } finally {
      setBusy(false);
    }
  }, []);

  const value = useMemo<BillingContextValue>(
    () => ({ usage, loading, busy, error, refresh, upgrade, manage, applyUsage: setUsage }),
    [usage, loading, busy, error, refresh, upgrade, manage]
  );

  return <BillingContext.Provider value={value}>{children}</BillingContext.Provider>;
}

export function useBilling(): BillingContextValue {
  const ctx = useContext(BillingContext);
  if (!ctx) {
    throw new Error("useBilling must be used within a BillingProvider");
  }
  return ctx;
}
