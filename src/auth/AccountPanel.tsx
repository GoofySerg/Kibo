import { CreditCard, LogOut, Mail, ShieldCheck, Sparkles } from "lucide-react";
import { useState } from "react";
import { useAuth } from "./AuthContext";
import { useBilling } from "../billing/BillingContext";

type Mode = "signin" | "signup";

// Account tab: session-aware. Shows sign in / create account when logged out, and
// profile + plan + sign out when logged in. All calls go through the IPC bridge.
export default function AccountPanel() {
  const { state, loading, error: authError, refresh, signIn, signUp, signOut } = useAuth();
  const { usage, busy: billingBusy, error: billingError, upgrade, manage } = useBilling();
  const [mode, setMode] = useState<Mode>("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  if (loading) {
    return (
      <section className="panel-section">
        <p className="context-parse-status">Checking your session…</p>
      </section>
    );
  }

  if (!state.configured) {
    return (
      <section className="panel-section">
        <div className="status-card">
          <strong>Accounts not configured</strong>
          <span>
            Set SUPABASE_URL and SUPABASE_ANON_KEY, then restart Kibo to enable sign-in. Kibo still works locally
            without an account.
          </span>
        </div>
      </section>
    );
  }

  if (state.user) {
    return (
      <section className="panel-section reply-grid">
        <div className="status-card wide-field">
          <strong>{state.fullName || state.user.email || "Signed in"}</strong>
          <span>{state.user.email}</span>
        </div>
        <div
          className="wide-field"
          style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 800, fontSize: "0.82rem" }}
        >
          <ShieldCheck size={14} />
          {state.tier.toUpperCase()} plan{state.status ? ` · ${state.status}` : ""}
        </div>

        {usage && (
          <div className="status-card wide-field">
            <strong>Usage this month</strong>
            <span>
              {!usage.metered
                ? "Using your own API key — not metered."
                : usage.unlimited
                  ? `Unlimited replies on the ${usage.tier.toUpperCase()} plan.`
                  : `${usage.used} of ${usage.limit} replies used.`}
            </span>
            {usage.metered && !usage.unlimited && usage.periodEnd && (
              <span>Resets {new Date(usage.periodEnd).toLocaleDateString()}.</span>
            )}
          </div>
        )}

        {billingError && <p className="notice wide-field">{billingError}</p>}

        {state.tier === "free" ? (
          <button
            type="button"
            className="auth-submit wide-field"
            onClick={() => void upgrade()}
            disabled={billingBusy}
          >
            <Sparkles size={16} />
            {billingBusy ? "Opening checkout…" : "Upgrade to Pro"}
          </button>
        ) : (
          <button
            type="button"
            className="auth-submit wide-field"
            onClick={() => void manage()}
            disabled={billingBusy}
          >
            <CreditCard size={16} />
            {billingBusy ? "Opening…" : "Manage subscription"}
          </button>
        )}

        <button type="button" className="auth-submit wide-field" onClick={() => void signOut()}>
          <LogOut size={16} />
          Sign out
        </button>
      </section>
    );
  }

  async function submit() {
    setError("");
    setNotice("");
    if (!email.trim() || !password) {
      setError("Enter your email and password.");
      return;
    }
    setBusy(true);
    try {
      const result = mode === "signin" ? await signIn(email, password) : await signUp(email, password);
      if (!result.ok) {
        setError(result.error || "Something went wrong.");
        return;
      }
      if (result.needsConfirmation) {
        setNotice("Check your inbox to confirm your email, then sign in.");
      }
      setPassword("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel-section reply-grid">
      <nav className="tabs auth-tabs wide-field" aria-label="Sign in or create account">
        <button type="button" className={mode === "signin" ? "active" : ""} onClick={() => setMode("signin")}>
          Sign in
        </button>
        <button type="button" className={mode === "signup" ? "active" : ""} onClick={() => setMode("signup")}>
          Create account
        </button>
      </nav>

      <label className="wide-field">
        <span>Email</span>
        <input
          type="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="you@example.com"
          autoComplete="email"
        />
      </label>

      <label className="wide-field">
        <span>Password</span>
        <input
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          placeholder="••••••••"
          autoComplete={mode === "signin" ? "current-password" : "new-password"}
        />
      </label>

      {authError && (
        <div className="status-card wide-field">
          <strong>Couldn’t check your session</strong>
          <span>{authError}</span>
          <button type="button" onClick={() => void refresh()}>
            Try again
          </button>
        </div>
      )}
      {error && <p className="notice wide-field">{error}</p>}
      {notice && <p className="context-parse-status wide-field">{notice}</p>}

      <button type="button" className="auth-submit wide-field" onClick={submit} disabled={busy}>
        <Mail size={16} />
        {busy ? "Working…" : mode === "signin" ? "Sign in" : "Create account"}
      </button>
    </section>
  );
}
