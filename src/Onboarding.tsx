import { ArrowRight, Check, KeyRound, Sparkles, X } from "lucide-react";
import { useState } from "react";
import type { KiboSettings } from "./types";

// A built-in sample so a brand-new user gets a real "draft a reply" moment before
// they have captured anything from their own chats.
const SAMPLE_CONVERSATION =
  "Alex: hey, are we still on for tonight?\nMe: yeah! what time works\nAlex: 7ish? and can you bring the speaker";

type OnboardingProps = {
  settings: KiboSettings;
  onSettingsChange: (settings: KiboSettings) => void;
  onComplete: () => void;
};

type Step = "welcome" | "key" | "try" | "done";

const STEP_ORDER: Step[] = ["welcome", "key", "try", "done"];

export default function Onboarding({ settings, onSettingsChange, onComplete }: OnboardingProps) {
  const [step, setStep] = useState<Step>("welcome");
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [keyStatus, setKeyStatus] = useState("");
  const [savingKey, setSavingKey] = useState(false);
  const [sampleReplies, setSampleReplies] = useState<string[]>([]);
  const [trying, setTrying] = useState(false);
  const [tryError, setTryError] = useState("");

  async function saveKey() {
    setSavingKey(true);
    setKeyStatus("Checking the key with OpenAI…");
    try {
      const { keyValidation, ...next } = await window.kibo.saveSettings({ apiKey: apiKeyDraft.trim() || undefined });
      onSettingsChange(next as KiboSettings);

      if (next.hasApiKey) {
        setKeyStatus(keyValidation?.valid ? "Key verified with OpenAI." : "Key saved.");
        setStep("try");
      } else if (keyValidation && !keyValidation.valid) {
        setKeyStatus(keyValidation.message);
      } else {
        setKeyStatus("Add a key to continue, or skip setup for now.");
      }
    } finally {
      setSavingKey(false);
    }
  }

  async function trySample() {
    setTrying(true);
    setTryError("");
    try {
      const response = await window.kibo.generateReplies({
        person: "Alex",
        relationship: "friend",
        tone: "Calm",
        outcome: "confirm plans",
        message: SAMPLE_CONVERSATION,
        context: SAMPLE_CONVERSATION,
        contextConfirmed: true
      });
      const replies = response.replies?.length ? response.replies : response.fallbackReplies || [];
      setSampleReplies(replies);
      if (replies.length) {
        setStep("done");
      } else {
        setTryError(response.error || "No replies came back. You can still finish setup.");
      }
    } catch (error) {
      setTryError(String((error as Error).message || error));
    } finally {
      setTrying(false);
    }
  }

  async function finish() {
    const next = await window.kibo.completeOnboarding();
    onSettingsChange(next);
    onComplete();
  }

  const activeIndex = STEP_ORDER.indexOf(step);

  return (
    <div className="onboarding-overlay" role="dialog" aria-modal="true" aria-label="Welcome to Kibo">
      <div className="onboarding-card">
        <button type="button" className="onboarding-skip" onClick={finish} aria-label="Skip setup">
          <X size={16} />
        </button>

        <div className="onboarding-dots" aria-hidden="true">
          {STEP_ORDER.map((dot, index) => (
            <span key={dot} className={index <= activeIndex ? "dot active" : "dot"} />
          ))}
        </div>

        {step === "welcome" && (
          <section className="onboarding-step">
            <Sparkles size={28} className="onboarding-icon" />
            <h1>Hey, I'm Kibo.</h1>
            <p>
              I draft text replies that actually sound like you. Capture a conversation, tell me the vibe, and I'll
              hand you three sendable options. Everything stays on your device unless you choose otherwise.
            </p>
            <button type="button" className="primary" onClick={() => setStep("key")}>
              Get started
              <ArrowRight size={16} />
            </button>
          </section>
        )}

        {step === "key" && (
          <section className="onboarding-step">
            <KeyRound size={28} className="onboarding-icon" />
            <h1>Connect OpenAI</h1>
            <p>
              Kibo uses your own OpenAI API key, billed to you directly. Paste it below — I'll verify it before
              saving, and store it {settings.secureStorage ? "encrypted on this machine" : "for this session only"}.
            </p>
            <ol className="onboarding-howto">
              <li>
                Open <strong>platform.openai.com/api-keys</strong>
              </li>
              <li>Click “Create new secret key”, copy it</li>
              <li>Paste it here (starts with “sk-”)</li>
            </ol>
            <input
              type="password"
              value={apiKeyDraft}
              onChange={(event) => setApiKeyDraft(event.target.value)}
              placeholder="sk-..."
              aria-label="OpenAI API key"
            />
            {keyStatus && <p className="onboarding-status">{keyStatus}</p>}
            <div className="onboarding-actions">
              <button type="button" className="ghost" onClick={() => setStep("try")}>
                Skip for now
              </button>
              <button type="button" className="primary" onClick={saveKey} disabled={savingKey || !apiKeyDraft.trim()}>
                {savingKey ? "Verifying…" : "Verify & continue"}
              </button>
            </div>
          </section>
        )}

        {step === "try" && (
          <section className="onboarding-step">
            <Sparkles size={28} className="onboarding-icon" />
            <h1>Try it on a sample</h1>
            <p>Here's a quick chat. I'll draft a reply to Alex so you can see how it feels.</p>
            <pre className="onboarding-sample">{SAMPLE_CONVERSATION}</pre>
            {tryError && <p className="onboarding-status error">{tryError}</p>}
            <div className="onboarding-actions">
              <button type="button" className="ghost" onClick={finish}>
                Skip
              </button>
              <button type="button" className="primary" onClick={trySample} disabled={trying}>
                {trying ? "Drafting…" : settings.hasApiKey ? "Draft a reply" : "See a sample draft"}
              </button>
            </div>
          </section>
        )}

        {step === "done" && (
          <section className="onboarding-step">
            <Check size={28} className="onboarding-icon" />
            <h1>That's the whole idea</h1>
            {sampleReplies.length > 0 && (
              <div className="onboarding-replies">
                {sampleReplies.map((reply) => (
                  <p key={reply}>{reply}</p>
                ))}
              </div>
            )}
            <p>
              Capture any chat with the <strong>Capture Text</strong> button, or summon me anywhere with{" "}
              <strong>Ctrl+Shift+L</strong>. Let's go.
            </p>
            <button type="button" className="primary" onClick={finish}>
              Start using Kibo
              <ArrowRight size={16} />
            </button>
          </section>
        )}
      </div>
    </div>
  );
}
