import {
  BarChart3,
  BookOpen,
  Clipboard,
  Copy,
  Eye,
  Minimize2,
  PenLine,
  Send,
  Settings,
  ShieldCheck,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  UserCircle,
  X
} from "lucide-react";
import { PointerEvent, useEffect, useRef, useState } from "react";
import KiboCharacter from "./KiboCharacter";
import Onboarding from "./Onboarding";
import AccountPanel from "./auth/AccountPanel";
import { useBilling } from "./billing/BillingContext";
import type {
  ActiveWindowPayload,
  AnalyticsSnapshot,
  ContactStyleProfile,
  ContextInspectionResult,
  ContextSettings,
  KiboExpression,
  KiboSettings,
  RefineInstruction,
  ReplyPayload
} from "./types";

const refineChips: Array<{ instruction: RefineInstruction; label: string }> = [
  { instruction: "shorter", label: "Shorter" },
  { instruction: "longer", label: "Longer" },
  { instruction: "warmer", label: "Warmer" },
  { instruction: "direct", label: "More direct" },
  { instruction: "grammar", label: "Fix grammar" }
];

type TabId = "reply" | "learn" | "settings" | "account";

type ExamplesDraft = {
  person: string;
  relationship: string;
  text: string;
};

const idleComments = [
  "Double-click me if the text situation gets dramatic.",
  "I am small, but my opinions are correctly sized.",
  "If a message starts with 'we need to talk', I recommend hydration.",
  "Standing by. I only use text you add. Classy, really.",
  "Ready to translate panic into words."
];

const greetings = [
  "Double-click me when you need reply damage control.",
  "Tiny Kibo online. Social risk department is open.",
  "I am here. Small, floaty, and mildly judgemental.",
  "I know what they want to hear, trust me :) ."
];

const toneOptions = ["Calm", "Flirty", "Professional", "Savage but safe", "Apology", "Boundary"];
const expressionCycle: KiboExpression[] = ["happy", "wave", "thinking", "confused", "facepalm", "celebrate"];

function estimateTokens(text: string) {
  return Math.max(0, Math.ceil(text.trim().length / 4));
}

function contextSizeLabel(text: string, serverEstimate?: number) {
  const trimmed = text.trim();
  if (!trimmed) return "No context yet";
  const tokens = serverEstimate || estimateTokens(trimmed);
  return `${trimmed.length.toLocaleString()} chars, about ${tokens.toLocaleString()} tokens`;
}

function compactTitle(title: string) {
  if (!title) return "desktop";
  return title.length > 42 ? `${title.slice(0, 39)}...` : title;
}

function profileName(profile: ContactStyleProfile) {
  return profile.displayName?.trim() || "Unknown contact";
}

function profileSearchTerms(profile: ContactStyleProfile) {
  return Array.from(new Set([profile.displayName, ...(profile.aliases || [])].map((term) => term?.trim()).filter(Boolean) as string[]));
}

function exactProfileMatches(profiles: ContactStyleProfile[], value: string) {
  const query = value.trim().toLowerCase();
  if (!query) return [];

  return profiles.filter((profile) =>
    profileSearchTerms(profile).some((term) => term.toLowerCase() === query)
  );
}

function possibleProfileMatches(profiles: ContactStyleProfile[], value: string) {
  const query = value.trim().toLowerCase();
  if (query.length < 2) return [];

  return profiles.filter((profile) =>
    profileSearchTerms(profile).some((term) => term.toLowerCase().startsWith(query))
  );
}

function uniqueProfiles(profiles: ContactStyleProfile[]) {
  const seen = new Set<string>();
  return profiles.filter((profile) => {
    if (seen.has(profile.contactId)) return false;
    seen.add(profile.contactId);
    return true;
  });
}

function personNameIssue(profiles: ContactStyleProfile[], value: string, required: boolean) {
  const trimmed = value.trim();
  if (!trimmed) return required ? "Add a person name first." : "";

  const exact = uniqueProfiles(exactProfileMatches(profiles, trimmed));
  if (exact.length > 1) {
    return "Multiple stored people match that name. Select one from the suggestions or type a fuller name.";
  }

  const possible = uniqueProfiles(possibleProfileMatches(profiles, trimmed));
  if (exact.length === 0 && possible.length > 1) {
    return "That name is ambiguous. Select a stored person or type a fuller name.";
  }

  return "";
}

export default function App() {
  const [expanded, setExpandedState] = useState(false);
  const [activeTab, setActiveTab] = useState<TabId>("reply");
  const [expression, setExpression] = useState<KiboExpression>("idle");
  const [speech, setSpeech] = useState(greetings[new Date().getHours() < 12 ? 0 : 1]);
  const [activeWindow, setActiveWindow] = useState<ActiveWindowPayload>({ title: "", isMessaging: false });
  const [settings, setSettings] = useState<KiboSettings>({
    model: "gpt-5-mini",
    hasApiKey: false,
    keyNeedsReentry: false,
    secureStorage: false,
    keyStorage: "session-only",
    // Default true so the onboarding overlay does not flash before real settings
    // load; the getSettings() resolve below flips it for genuine first runs.
    onboardingComplete: true,
    analyticsEnabled: false
  });
  const [replyPayload, setReplyPayload] = useState<ReplyPayload>({
    person: "",
    relationship: "",
    tone: "Calm",
    outcome: "",
    message: "",
    context: ""
  });
  const [analysisSummary, setAnalysisSummary] = useState("");
  const [screenReadStatus, setScreenReadStatus] = useState("");
  const [contextStrategy, setContextStrategy] = useState("");
  const [contextParseStatus, setContextParseStatus] = useState("");
  const [estimatedContextTokens, setEstimatedContextTokens] = useState(0);
  const [replies, setReplies] = useState<string[]>([]);
  const [selectedReply, setSelectedReply] = useState("");
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [modelDraft, setModelDraft] = useState("gpt-5-mini");
  const [examplesDraft, setExamplesDraft] = useState<ExamplesDraft>({ person: "", relationship: "", text: "" });
  const [learning, setLearning] = useState(false);
  const [learnStatus, setLearnStatus] = useState("");
  const [learnError, setLearnError] = useState("");
  const [busy, setBusy] = useState(false);
  const [offlineNotice, setOfflineNotice] = useState("");
  const [limitReached, setLimitReached] = useState(false);
  const billing = useBilling();
  const [tapIndex, setTapIndex] = useState(0);
  const [isConjuring, setIsConjuring] = useState(false);
  const [contextSettings, setContextSettings] = useState<ContextSettings>({ whitelist: [], allowUpload: false });
  const [profiles, setProfiles] = useState<ContactStyleProfile[]>([]);
  const [readingContext, setReadingContext] = useState(false);
  const [refiningInstruction, setRefiningInstruction] = useState<RefineInstruction | "">("");
  const [suggesting, setSuggesting] = useState(false);
  const [feedbackGiven, setFeedbackGiven] = useState<"positive" | "negative" | "">("");
  // The reply form is cleared after a successful generate, so snapshot what we need
  // for refine + accept/reject (which happen after clearing).
  const [lastReplyMeta, setLastReplyMeta] = useState<{ person: string; incoming: string; tone: string; context: string }>({
    person: "",
    incoming: "",
    tone: "",
    context: ""
  });
  const [analytics, setAnalytics] = useState<AnalyticsSnapshot | null>(null);
  const [showOnboarding, setShowOnboarding] = useState(false);
  const dragState = useRef({ active: false, moved: false, x: 0, y: 0 });

  function track(name: string, meta?: Record<string, string | number | boolean>) {
    void window.kibo.recordEvent(name, meta);
  }

  const compact = !expanded;

  function speak(nextSpeech: string, nextExpression: KiboExpression = "happy") {
    setSpeech(nextSpeech);
    setExpression(nextExpression);
    window.setTimeout(() => setExpression("idle"), 2400);
  }

  async function setExpanded(expand: boolean) {
    setExpandedState(expand);
    await window.kibo.setExpanded(expand);
  }

  useEffect(() => {
    window.kibo.getSettings().then((nextSettings) => {
      setSettings(nextSettings);
      setModelDraft(nextSettings.model);
      if (!nextSettings.onboardingComplete) {
        // The wizard needs room: grow the window so the overlay is usable.
        setShowOnboarding(true);
        void setExpanded(true);
      }
    });
    window.kibo.getContextSettings().then(setContextSettings);
    window.kibo.listContactProfiles().then(setProfiles);
    window.kibo.getAnalytics().then(setAnalytics);

    const unsubExpanded = window.kibo.onExpanded((nextExpanded) => {
      setExpandedState(nextExpanded);
      setIsConjuring(false);
      if (nextExpanded) setActiveTab("reply");
    });
    const unsubTransition = window.kibo.onTransition((nextExpanded) => {
      setIsConjuring(nextExpanded);
      if (nextExpanded) {
        setExpression("celebrate");
        setSpeech("Building the window. Very advanced tiny construction.");
      }
    });
    const unsubMenu = window.kibo.onOpenMenu(() => {
      setExpandedState(true);
      setActiveTab("reply");
      speak("Opened. Show me the message and I will try not to make it worse.", "wave");
    });
    const unsubContext = window.kibo.onCapturedContext((text) => {
      setExpandedState(true);
      setActiveTab("reply");
      setReplyPayload((current) => ({ ...current, message: text, context: text }));
      setContextStrategy("Using selected text as the conversation context.");
      setEstimatedContextTokens(estimateTokens(text));
      setScreenReadStatus("Captured selected text.");
      setAnalysisSummary("Review the captured text, then generate a reply when it looks right.");
      speak("Captured the selected text. Review it, then we can draft.", "thinking");
      track("capture_text", { source: "selection" });
      void autoDetectContext(text);
    });
    const unsubWindow = window.kibo.onActiveWindow((payload) => {
      setActiveWindow(payload);
    });
    const unsubIndicator = window.kibo.onContextReadIndicator((active) => {
      setReadingContext(active);
    });

    return () => {
      unsubIndicator();
      unsubExpanded();
      unsubTransition();
      unsubMenu();
      unsubContext();
      unsubWindow();
    };
  }, []);

  useEffect(() => {
    const interval = window.setInterval(() => {
      if (!expanded) {
        setSpeech(idleComments[Math.floor(Math.random() * idleComments.length)]);
      }
    }, 52000);

    return () => window.clearInterval(interval);
  }, [expanded]);

  useEffect(() => {
    const source = replyPayload.context || replyPayload.message;

    if (!source.trim()) {
      setContextParseStatus("");
      setEstimatedContextTokens(0);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const inspection = await window.kibo.normalizeContext(source);
        if (cancelled) return;
        setContextStrategy(inspection.strategy);
        setContextParseStatus(describeContextInspection(inspection));
        setEstimatedContextTokens(inspection.estimatedTokens);
      } catch {
        // Ignore inspection failures; the context is still usable as-is.
      }
    }, 420);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [replyPayload.context, replyPayload.message]);

  function tapKibo() {
    if (dragState.current.moved) {
      return;
    }

    const next = expressionCycle[tapIndex % expressionCycle.length];
    setTapIndex((current) => current + 1);
    speak(idleComments[tapIndex % idleComments.length], next);
  }

  async function openKibo() {
    if (dragState.current.moved) {
      return;
    }

    await setExpanded(true);
    setActiveTab("reply");
    speak("Reply mode. Add the conversation and I will keep the drafting sensible.", "wave");
  }

  // Button-triggered capture flow: Kibo hides itself, captures the user-selected
  // region, extracts text locally, and drops the result into the
  // editable context box. Nothing is sent to the model until the user reviews it
  // and clicks Generate replies.
  async function readScreen() {
    setBusy(true);
    setExpression("screen");
    setSpeech("Drag a box around the messages. I'll capture just that part.");
    setScreenReadStatus("Draw a box around the messages...");
    setOfflineNotice("");
    setAnalysisSummary("");

    try {
      const result = await window.kibo.readScreenContext();

      if (result.ok && result.context.trim()) {
        const sourceLabel =
          result.source === "ocr"
            ? "selected screen area"
            : result.source === "clipboard"
              ? "clipboard text"
              : result.source;
        const confidencePct =
          typeof result.confidence === "number" ? ` | ${Math.round(result.confidence * 100)}% capture confidence` : "";
        const messagePart = result.debug?.messageCount
          ? ` | ${result.debug.messageCount} captured lines`
          : "";
        const fromPart = result.debug?.capturedTargetTitle ? ` | from ${compactTitle(result.debug.capturedTargetTitle)}` : "";

        setReplyPayload((current) => ({ ...current, message: result.context, context: result.context }));
        setEstimatedContextTokens(estimateTokens(result.context));
        setScreenReadStatus(`Captured text from ${sourceLabel}${messagePart}. Review and edit below before generating.`);
        setContextStrategy(`Source: ${result.source}${confidencePct}${fromPart}`);
        setContextParseStatus("");
        setAnalysisSummary("Review the captured text, fix any OCR mistakes, then generate a reply.");
        speak("Got it. Check the captured text, fix typos, then we generate.", "thinking");
        track("capture_text", { source: result.source });
        void autoDetectContext(result.context);
      } else if (result.error === "Selection cancelled.") {
        // Quiet, expected outcome - not a failure.
        setScreenReadStatus("");
        setContextStrategy("");
        speak("No worries, cancelled. Capture text whenever you're ready.", "idle");
      } else {
        // Keep failures user-visible and editable: surface the reason, and still
        // load any partial clipboard context so the user can fix it by hand.
        if (result.context?.trim()) {
          setReplyPayload((current) => ({ ...current, message: result.context, context: result.context }));
          setEstimatedContextTokens(estimateTokens(result.context));
        }
        setContextStrategy("");
        setScreenReadStatus(result.error || "Couldn't capture text.");
        setOfflineNotice(result.error || "Couldn't capture text. Copy the conversation and paste it into the box below.");
        speak("I couldn't read that cleanly. Paste the conversation below and we'll keep going.", "confused");
      }
    } catch (error) {
      const message = String((error as Error).message || error);
      setScreenReadStatus(`Text capture failed: ${message}`);
      setOfflineNotice(`Text capture failed: ${message}. Paste the conversation into the box below.`);
      speak("Text capture crashed instead of helping. Rude. Paste the text and we continue.", "confused");
    } finally {
      setBusy(false);
    }
  }

  function startDraggingKibo(event: PointerEvent<HTMLButtonElement>) {
    // Record the anchor pointer in screen space. The main process places the
    // window at anchor.window + (pointer - anchor.pointer) on every move, so the
    // pointer is the single source of truth — no accumulated delta to drift.
    dragState.current = { active: true, moved: false, x: event.screenX, y: event.screenY };
    event.currentTarget.setPointerCapture(event.pointerId);
    window.kibo.dragStart({ x: event.screenX, y: event.screenY });
  }

  function dragKibo(event: PointerEvent<HTMLButtonElement>) {
    const state = dragState.current;

    if (!state.active || expanded) {
      return;
    }

    // Keep a small threshold so a click/double-click is not treated as a drag,
    // but once moving, stream every position so tracking stays tight.
    if (!state.moved && Math.abs(event.screenX - state.x) + Math.abs(event.screenY - state.y) <= 2) {
      return;
    }

    state.moved = true;
    window.kibo.dragMove({ x: event.screenX, y: event.screenY });
  }

  function stopDraggingKibo(event: PointerEvent<HTMLButtonElement>) {
    if (dragState.current.active) {
      window.kibo.dragEnd();
    }
    dragState.current.active = false;
    event.currentTarget.releasePointerCapture(event.pointerId);
    window.setTimeout(() => {
      dragState.current.moved = false;
    }, 80);
  }

  async function captureSelection() {
    const text = await window.kibo.captureSelection();

    if (!text) {
      speak("I did not find selected text. Copy the message, paste it here, or use text capture.", "confused");
      return;
    }

    setReplyPayload((current) => ({ ...current, message: text, context: text }));
    setAnalysisSummary("Captured selected text.");
    setContextStrategy("Using selected text as the conversation context.");
    setEstimatedContextTokens(estimateTokens(text));
    setScreenReadStatus("Captured selected text.");
    speak("Captured. Review the text, then we can draft.", "thinking");
  }

  function describeContextInspection(inspection: ContextInspectionResult) {
    if (!inspection.normalizedContext.trim()) {
      return "No conversation text found yet.";
    }

    if (!inspection.parsed) {
      return "Using the captured text as-is.";
    }

    const people = inspection.participants.length ? ` from ${inspection.participants.join(", ")}` : "";
    const latest = inspection.latestMessage ? ` Latest: ${inspection.latestMessage.slice(0, 120)}` : "";
    return `Detected ${inspection.messageCount} messages${people}.${latest}`;
  }

  function updateReplyPayload<K extends keyof ReplyPayload>(key: K, value: ReplyPayload[K]) {
    setReplyPayload((current) => ({ ...current, [key]: value }));
  }

  function firstMissingReplyField() {
    if (!replyPayload.tone.trim()) return "What tone do you want?";
    if (!replyPayload.message.trim() && !replyPayload.context.trim()) return "Capture, select, copy, or paste the messages first.";
    const personIssue = personNameIssue(profiles, replyPayload.person, false);
    if (personIssue) return personIssue;
    return "";
  }

  // Reset the reply form to a clean slate. Generated replies are intentionally
  // left on screen so the user can still copy/paste them.
  function clearReplyInputs() {
    setReplyPayload({ person: "", relationship: "", tone: "Calm", outcome: "", message: "", context: "" });
    setAnalysisSummary("");
    setScreenReadStatus("");
    setContextStrategy("");
    setContextParseStatus("");
    setEstimatedContextTokens(0);
  }

  async function generateReplies() {
    const missing = firstMissingReplyField();

    if (missing) {
      setOfflineNotice(missing);
      speak(missing, "confused");
      return;
    }

    setBusy(true);
    setExpression("thinking");
    try {
      const inspection = await window.kibo.normalizeContext(replyPayload.context || replyPayload.message);
      setContextParseStatus(describeContextInspection(inspection));

      const payloadForRequest = {
        ...replyPayload,
        message: inspection.normalizedContext || replyPayload.message,
        context: inspection.normalizedContext || replyPayload.context
      };

      const response = await window.kibo.generateReplies(payloadForRequest);

      // Hit the monthly cap → show the paywall instead of replies or fallbacks.
      if (response.limitReached) {
        setLimitReached(true);
        if (response.usage) billing.applyUsage(response.usage);
        setOfflineNotice(response.error || "You've reached your monthly limit.");
        speak("You've used up this month's replies. Upgrade to keep going.", "confused");
        return;
      }

      if (response.error && !response.offline && (!response.replies || response.replies.length === 0)) {
        // Non-blocking error path (e.g. empty capture). We surface the message but
        // never reject input for "not looking like a conversation" anymore.
        setOfflineNotice(response.error);
        speak(response.error, "confused");
        return;
      }

      if (response.offline) {
        setOfflineNotice(`OpenAI did not return replies: ${response.error || "unknown error"}`);
        setReplies(response.fallbackReplies || []);
        setSelectedReply((response.fallbackReplies || [])[0] || "");
        setLastReplyMeta({
          person: replyPayload.person,
          incoming: inspection.latestMessage || "",
          tone: replyPayload.tone,
          context: payloadForRequest.context
        });
        setFeedbackGiven("");
        speak("OpenAI did not return replies. I am showing local fallback drafts instead.", "confused");
        clearReplyInputs();
        return;
      }

      setOfflineNotice("");
      setLimitReached(false);
      if (response.usage) billing.applyUsage(response.usage);
      setReplies(response.replies);
      setSelectedReply(response.replies[0] || "");
      setLastReplyMeta({
        person: replyPayload.person,
        incoming: inspection.latestMessage || "",
        tone: replyPayload.tone,
        context: payloadForRequest.context
      });
      setFeedbackGiven("");
      void refreshAnalytics();
      speak("Three options. I kept them human, which is annoyingly rare.", "celebrate");
      clearReplyInputs();
    } finally {
      setBusy(false);
    }
  }

  async function copySelectedReply() {
    if (!selectedReply) return;
    await window.kibo.copy(selectedReply);
    speak("Copied. If this goes badly, we deny everything.", "happy");
  }

  async function pasteSelectedReply() {
    if (!selectedReply) return;
    const pasted = await window.kibo.paste(selectedReply);
    speak(pasted ? "Pasted. Brave little send-adjacent moment." : "Copied, but I could not find the target chat.", pasted ? "wave" : "confused");
  }

  async function refreshAnalytics() {
    setAnalytics(await window.kibo.getAnalytics());
  }

  // Best-effort: infer relationship/tone/outcome from the captured text and fill in
  // any field the user has not already set. Never overrides explicit user input.
  async function autoDetectContext(text: string) {
    if (!text.trim()) return;
    setSuggesting(true);
    try {
      const suggestion = await window.kibo.suggestContext(text);
      setReplyPayload((current) => ({
        ...current,
        relationship: current.relationship || suggestion.relationship || "",
        tone: suggestion.tone || current.tone,
        outcome: current.outcome || suggestion.outcome || ""
      }));
      if (suggestion.summary) {
        setAnalysisSummary(suggestion.summary);
      }
    } catch {
      // Auto-detect is best-effort; ignore failures and leave fields as-is.
    } finally {
      setSuggesting(false);
    }
  }

  async function refineSelectedReply(instruction: RefineInstruction) {
    if (!selectedReply || refiningInstruction) return;
    setRefiningInstruction(instruction);
    try {
      const result = await window.kibo.refineReply({
        reply: selectedReply,
        instruction,
        person: lastReplyMeta.person || undefined,
        tone: lastReplyMeta.tone || undefined,
        context: lastReplyMeta.context || undefined
      });

      if (result.ok && result.reply) {
        const refined = result.reply;
        setReplies((current) => current.map((reply) => (reply === selectedReply ? refined : reply)));
        setSelectedReply(refined);
        setFeedbackGiven("");
        await refreshAnalytics();
        speak("Tweaked it. Better?", "happy");
      } else {
        setOfflineNotice(result.error || "Could not refine that reply.");
        speak(result.error || "That refine attempt failed.", "confused");
      }
    } finally {
      setRefiningInstruction("");
    }
  }

  async function sendReplyFeedback(signal: "positive" | "negative") {
    if (!selectedReply || feedbackGiven) return;
    setFeedbackGiven(signal);
    await window.kibo.recordReplyFeedback({
      person: lastReplyMeta.person || undefined,
      incoming: lastReplyMeta.incoming,
      reply: selectedReply,
      tone: lastReplyMeta.tone,
      outcomeSignal: signal
    });
    await refreshAnalytics();
    await refreshProfiles();
    speak(
      signal === "positive" ? "Noted — I'll lean into that style." : "Got it, I'll steer away from that next time.",
      signal === "positive" ? "celebrate" : "thinking"
    );
  }

  async function saveSettings() {
    const { keyValidation, ...next } = await window.kibo.saveSettings({
      apiKey: apiKeyDraft || undefined,
      model: modelDraft
    });
    setSettings(next);

    // OpenAI was reached and rejected the key (bad format or auth) — it was not
    // saved. Keep the draft so the user can correct it, and show why.
    if (keyValidation && !keyValidation.valid && (keyValidation.formatOk === false || keyValidation.reachedOpenAI)) {
      setOfflineNotice(keyValidation.message);
      speak(keyValidation.message, "confused");
      return;
    }

    setApiKeyDraft("");
    setOfflineNotice("");
    speak(
      keyValidation?.valid
        ? "API key verified with OpenAI and saved."
        : keyValidation && !keyValidation.reachedOpenAI
          ? "Saved, but I could not reach OpenAI to verify it. Check your connection."
          : next.hasApiKey
            ? next.secureStorage
              ? "API key saved with OS encryption."
              : "API key kept for this session only. Safer than writing it naked to disk."
            : "Settings saved.",
      keyValidation?.valid ? "celebrate" : "happy"
    );
  }

  async function toggleAllowUpload() {
    const saved = await window.kibo.setContextSettings({
      ...contextSettings,
      allowUpload: !contextSettings.allowUpload
    });
    setContextSettings(saved);
    speak(
      saved.allowUpload
        ? "Opt-in on. Learned example replies can now be sent to OpenAI to sharpen suggestions."
        : "Opt-in off. Learned raw examples stay on this device.",
      "happy"
    );
  }

  async function refreshProfiles() {
    setProfiles(await window.kibo.listContactProfiles());
  }

  async function toggleAnalytics() {
    const next = await window.kibo.setAnalyticsEnabled(!settings.analyticsEnabled);
    setSettings(next);
    await refreshAnalytics();
    speak(
      next.analyticsEnabled
        ? "Local analytics on. It stays on this device and helps me see what's working."
        : "Analytics off. Nothing is recorded.",
      "happy"
    );
  }

  function profileFromInput(value: string) {
    const matches = uniqueProfiles(exactProfileMatches(profiles, value));
    return matches.length === 1 ? matches[0] : null;
  }

  function updateReplyPerson(value: string) {
    const profile = profileFromInput(value);
    setReplyPayload((current) => ({
      ...current,
      person: profile ? profileName(profile) : value,
      relationship: profile?.relationship || current.relationship
    }));
  }

  function updateLearnPerson(value: string) {
    const profile = profileFromInput(value);
    setExamplesDraft((draft) => ({
      ...draft,
      person: profile ? profileName(profile) : value,
      relationship: profile?.relationship || draft.relationship
    }));
    if (learnError) setLearnError("");
  }

  async function deleteLearnedProfile(profile: ContactStyleProfile) {
    await window.kibo.deleteContactProfile(profile.displayName || "");
    await refreshProfiles();
    speak(`Forgot the learned style for ${profile.displayName || "that contact"}.`, "happy");
  }

  async function deleteAllLearned() {
    await window.kibo.deleteAllProfiles();
    await refreshProfiles();
    speak("Cleared every learned style. Clean slate.", "happy");
  }

  // Explicit, user-initiated learning. Nothing is read automatically: Kibo only
  // analyses the conversation the user pastes here, on this device.
  async function learnFromExamples() {
    const personIssue = personNameIssue(profiles, examplesDraft.person, true);
    if (personIssue) {
      setLearnError(personIssue);
      return;
    }

    const matchedProfile = profileFromInput(examplesDraft.person);
    const person = (matchedProfile ? profileName(matchedProfile) : examplesDraft.person).trim();
    const text = examplesDraft.text.trim();

    setLearnStatus("");
    if (!text) {
      setLearnError("Paste a few messages so Kibo has something to learn from.");
      return;
    }

    setLearnError("");
    setLearning(true);
    setExpression("thinking");
    try {
      const result = await window.kibo.learnFromExamples({
        person,
        relationship: examplesDraft.relationship.trim() || matchedProfile?.relationship || undefined,
        text
      });

      if (!result.ok || !result.profile) {
        setLearnError(result.error || "Couldn't learn from that. Try pasting a clearer conversation.");
        speak("I couldn't make sense of that paste. Put each message on its own line and try again.", "confused");
        return;
      }

      const yours = result.summary?.yourMessages ?? 0;
      const theirs = result.summary?.theirMessages ?? 0;
      setLearnStatus(
        `Learned ${person}'s style from ${result.summary?.totalMessages ?? 0} messages (${yours} yours, ${theirs} theirs).`
      );
      setExamplesDraft({ person: "", relationship: "", text: "" });
      await refreshProfiles();
      speak(`Studied how you text ${person}. I'll mirror that style next time.`, "celebrate");
    } catch (error) {
      setLearnError(`Couldn't analyze that: ${String((error as Error).message || error)}`);
      speak("That analysis fell over. Try again with the conversation pasted as plain text.", "confused");
    } finally {
      setLearning(false);
    }
  }

  function renderReplyTab() {
    const hasContext = Boolean(
      replyPayload.message.trim() ||
        replyPayload.context.trim() ||
        replyPayload.person.trim() ||
        replyPayload.relationship.trim() ||
        replyPayload.outcome.trim()
    );
    const replyPersonIssue = personNameIssue(profiles, replyPayload.person, false);

    return (
      <section className="panel-section reply-grid">
        <datalist id="reply-person-options">
          {profiles.flatMap((profile) =>
            profileSearchTerms(profile).map((term) => (
              <option
                key={`${profile.contactId}-${term}`}
                value={term}
                label={`${profileName(profile)}${profile.relationship ? `, ${profile.relationship}` : ""}`}
              />
            ))
          )}
        </datalist>

        <div className="analysis-card wide-field">
          <div>
            <strong>Capture conversation text</strong>
            <span>
              Drag a box around the messages. Kibo captures just that area locally and drops the text below
              for you to review before anything is sent.
            </span>
            <span className="capture-hint">
              For best results, upload a screenshot of a message conversation. Other screenshots may not work
              correctly.
            </span>
          </div>
          <button type="button" className="primary" onClick={readScreen} disabled={busy}>
            <Eye size={16} />
            {busy ? "Capturing text..." : "Capture Text"}
          </button>
        </div>

        <label className="wide-field context-field">
          <span>Conversation text</span>
          <textarea
            value={replyPayload.message}
            onChange={(event) => {
              updateReplyPayload("message", event.target.value);
              updateReplyPayload("context", event.target.value);
              setContextStrategy(
                event.target.value.trim()
                  ? "Kibo will use this context with an automatic token budget when replies are generated."
                  : ""
              );
              setContextParseStatus("");
              setEstimatedContextTokens(estimateTokens(event.target.value));
              setScreenReadStatus(event.target.value.trim() ? "Pasted conversation." : "");
              setAnalysisSummary("");
              if (offlineNotice) setOfflineNotice("");
            }}
            placeholder="Paste or capture the message thread here."
          />
          <small className="context-meta">
            {contextSizeLabel(replyPayload.context || replyPayload.message, estimatedContextTokens)}
            {contextStrategy ? ` | ${contextStrategy}` : ""}
          </small>
        </label>

        {(screenReadStatus || analysisSummary) && (
          <div className="capture-summary wide-field">
            <div className="capture-summary-top">
              {screenReadStatus && <strong>{screenReadStatus}</strong>}
            </div>
            {contextParseStatus && <p>{contextParseStatus}</p>}
            {analysisSummary && <p>{analysisSummary}</p>}
            {suggesting && <p className="suggesting-hint">Reading the vibe to pre-fill tone &amp; relationship…</p>}
          </div>
        )}

        {hasContext && (
          <>
            <label>
              <span>Person</span>
              <input
                list="reply-person-options"
                value={replyPayload.person}
                onChange={(event) => updateReplyPerson(event.target.value)}
                placeholder="Alex, my boss, my crush..."
              />
              {replyPersonIssue && <small className="field-error">{replyPersonIssue}</small>}
            </label>
            <label>
              <span>Relationship (optional)</span>
              <input
                value={replyPayload.relationship}
                onChange={(event) => updateReplyPayload("relationship", event.target.value)}
                placeholder="Friend, manager, date..."
              />
            </label>
            <label>
              <span>Tone</span>
              <select value={replyPayload.tone} onChange={(event) => updateReplyPayload("tone", event.target.value)}>
                {toneOptions.map((tone) => (
                  <option key={tone}>{tone}</option>
                ))}
              </select>
            </label>
            <label>
              <span>Desired outcome (optional)</span>
              <input
                value={replyPayload.outcome}
                onChange={(event) => updateReplyPayload("outcome", event.target.value)}
                placeholder="De-escalate, say no, flirt back..."
              />
            </label>
            {offlineNotice && activeTab === "reply" && <p className="notice wide-field">{offlineNotice}</p>}
            {billing.usage && billing.usage.metered && (
              <div
                className="wide-field"
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  fontSize: "0.78rem",
                  fontWeight: 700,
                  opacity: 0.85
                }}
              >
                <span>
                  {billing.usage.unlimited
                    ? `${billing.usage.tier.toUpperCase()} · unlimited replies`
                    : `${billing.usage.used}/${billing.usage.limit} replies used this month`}
                </span>
                {billing.usage.tier === "free" && (
                  <button
                    type="button"
                    onClick={() => void billing.upgrade()}
                    disabled={billing.busy}
                    style={{ padding: "2px 10px", fontSize: "0.74rem" }}
                  >
                    {billing.busy ? "Opening…" : "Upgrade"}
                  </button>
                )}
              </div>
            )}
            {limitReached && (
              <div className="status-card wide-field">
                <strong>Monthly limit reached</strong>
                <span>You've used all your replies this month. Upgrade to Pro for more.</span>
                <button type="button" onClick={() => void billing.upgrade()} disabled={billing.busy}>
                  <Sparkles size={16} />
                  {billing.busy ? "Opening checkout…" : "Upgrade to Pro"}
                </button>
              </div>
            )}
            <div className="reply-actions">
              <button type="button" onClick={captureSelection}>
                <Clipboard size={16} />
                Capture selection
              </button>
              <button
                type="button"
                className="primary"
                onClick={generateReplies}
                disabled={busy || Boolean(replyPersonIssue)}
              >
                <Sparkles size={16} />
                Generate replies
              </button>
            </div>
          </>
        )}
        {replies.length > 0 && (
          <div className="reply-list wide-field">
            {offlineNotice && activeTab === "reply" && <p className="notice">{offlineNotice}</p>}
            {replies.map((reply) => (
              <button
                type="button"
                className={`reply-card ${selectedReply === reply ? "selected" : ""}`}
                key={reply}
                onClick={() => setSelectedReply(reply)}
              >
                {reply}
              </button>
            ))}
          </div>
        )}
        {selectedReply && (
          <div className="reply-refine wide-field">
            <div className="refine-chips" role="group" aria-label="Refine the selected reply">
              {refineChips.map((chip) => (
                <button
                  type="button"
                  key={chip.instruction}
                  className="chip"
                  onClick={() => refineSelectedReply(chip.instruction)}
                  disabled={Boolean(refiningInstruction)}
                >
                  {refiningInstruction === chip.instruction ? "Refining…" : chip.label}
                </button>
              ))}
            </div>
            <div className="reply-feedback">
              <button
                type="button"
                className={feedbackGiven === "positive" ? "chip active" : "chip"}
                onClick={() => sendReplyFeedback("positive")}
                disabled={Boolean(feedbackGiven)}
                aria-label="Good reply"
              >
                <ThumbsUp size={14} />
              </button>
              <button
                type="button"
                className={feedbackGiven === "negative" ? "chip active" : "chip"}
                onClick={() => sendReplyFeedback("negative")}
                disabled={Boolean(feedbackGiven)}
                aria-label="Bad reply"
              >
                <ThumbsDown size={14} />
              </button>
              {feedbackGiven && <span className="feedback-thanks">Thanks — noted.</span>}
            </div>
          </div>
        )}
        {selectedReply && (
          <div className="reply-actions sticky-actions">
            <button type="button" onClick={copySelectedReply}>
              <Copy size={16} />
              Copy
            </button>
            <button type="button" className="primary" onClick={pasteSelectedReply}>
              <Send size={16} />
              Paste
            </button>
          </div>
        )}
      </section>
    );
  }

  function renderLearnTab() {
    const learnPersonIssue = personNameIssue(profiles, examplesDraft.person, false);

    return (
      <section className="panel-section reply-grid">
        <datalist id="learn-person-options">
          {profiles.flatMap((profile) =>
            profileSearchTerms(profile).map((term) => (
              <option
                key={`learn-${profile.contactId}-${term}`}
                value={term}
                label={`${profileName(profile)}${profile.relationship ? `, ${profile.relationship}` : ""}`}
              />
            ))
          )}
        </datalist>

        <div className="analysis-card wide-field">
          <div>
            <strong>Add conversation examples</strong>
            <span>
              Paste real messages from a chat with someone. Kibo studies the tone, wording, length and pacing
              that work with them from conversation examples you add here.
            </span>
          </div>
        </div>

        <label className="wide-field">
          <span>Person</span>
          <input
            list="learn-person-options"
            value={examplesDraft.person}
            onChange={(event) => updateLearnPerson(event.target.value)}
            placeholder="Alex, my boss, my partner..."
          />
          {learnPersonIssue && <small className="field-error">{learnPersonIssue}</small>}
        </label>

        <label className="wide-field">
          <span>Your relationship (optional)</span>
          <input
            value={examplesDraft.relationship}
            onChange={(event) => setExamplesDraft((draft) => ({ ...draft, relationship: event.target.value }))}
            placeholder="Friend, manager, date..."
          />
        </label>

        <label className="wide-field context-field">
          <span>Paste the conversation</span>
          <textarea
            value={examplesDraft.text}
            onChange={(event) => {
              setExamplesDraft((draft) => ({ ...draft, text: event.target.value }));
              if (learnError) setLearnError("");
            }}
            placeholder={"Label your own lines \"Me:\" so Kibo can tell them apart, e.g.\nAlex: hey are we still on for tonight?\nMe: yeah! see you at 7"}
          />
          <small className="context-meta">
            Tip: more messages give a clearer style. Your lines teach Kibo how you like to sound.
          </small>
        </label>

        {learnError && <p className="notice wide-field">{learnError}</p>}
        {learnStatus && <p className="context-parse-status wide-field">{learnStatus}</p>}

        <div className="reply-actions wide-field">
          <button type="button" className="primary" onClick={learnFromExamples} disabled={learning}>
            <Sparkles size={16} />
            {learning ? "Analyzing examples…" : "Analyze & save examples"}
          </button>
        </div>

        <div className="memory-block wide-field">
          <h2>Learned styles</h2>
          <div className="contact-list">
            {profiles.length === 0 && (
              <p className="empty-memory">No styles learned yet. Paste a conversation above to begin.</p>
            )}
            {profiles.map((profile) => (
              <article key={profile.contactId}>
                <div className="contact-heading">
                  <strong>{profile.displayName || "Unknown contact"}</strong>
                  <button
                    type="button"
                    onClick={() => deleteLearnedProfile(profile)}
                    aria-label={`Delete learned style for ${profile.displayName || "contact"}`}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
                {profile.relationship && <span>{profile.relationship}</span>}
                <span>
                  {profile.preferredLength} replies
                  {profile.avgWordsPerMessage ? ` (~${profile.avgWordsPerMessage} words)` : ""}, {profile.emojiFrequency} emoji,{" "}
                  {profile.directness || "balanced"}
                </span>
                <small>{profile.tone.length ? `Tone: ${profile.tone.join(", ")}` : "tone not detected yet"}</small>
                {profile.commonPhrases?.length ? <small>Phrases: {profile.commonPhrases.join(", ")}</small> : null}
                {profile.cadence ? <small>Pacing: {profile.cadence}</small> : null}
                {profile.exampleMessageCount ? (
                  <small>Learned from {profile.exampleMessageCount} messages</small>
                ) : null}
              </article>
            ))}
          </div>
        </div>
      </section>
    );
  }

  function renderSettingsTab() {
    return (
      <section className="panel-section settings-grid">
        <div className="status-card">
          <strong>{settings.hasApiKey ? "OpenAI connected" : "Offline mode"}</strong>
          <span>
            {settings.keyNeedsReentry
              ? "Your saved key could not be decrypted on this machine. Re-enter it below to reconnect."
              : settings.secureStorage
                ? "API key is stored with Electron safeStorage."
                : "API key is session-only on this machine because encrypted storage is unavailable."}
          </span>
        </div>
        <label>
          <span>OpenAI API key</span>
          <input
            value={apiKeyDraft}
            onChange={(event) => setApiKeyDraft(event.target.value)}
            type="password"
            placeholder={settings.hasApiKey ? "Saved" : "sk-..."}
          />
        </label>
        <label>
          <span>Model</span>
          <input value={modelDraft} onChange={(event) => setModelDraft(event.target.value)} />
        </label>
        <button type="button" className="primary" onClick={saveSettings}>
          Save settings
        </button>

        <div className="privacy-block" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <strong style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <ShieldCheck size={15} />
            Privacy
          </strong>
          <span style={{ fontSize: 12, opacity: 0.8 }}>
            Text capture only uses the box you draw, OCRs it on this device, and shows you the text
            before anything is sent. Captured images never leave your computer.
          </span>

          <label style={{ display: "flex", alignItems: "center", gap: 8, flexDirection: "row" }}>
            <input type="checkbox" checked={contextSettings.allowUpload} onChange={toggleAllowUpload} />
            <span style={{ fontSize: 12 }}>
              Let learned example replies be sent to OpenAI to improve suggestions (off by default; raw
              messages otherwise never leave this device).
            </span>
          </label>

          {profiles.length > 0 && (
            <button
              type="button"
              onClick={deleteAllLearned}
              style={{ alignSelf: "flex-start", display: "flex", alignItems: "center", gap: 6 }}
            >
              <Trash2 size={14} />
              Delete all learned styles ({profiles.length})
            </button>
          )}
        </div>

        <div className="privacy-block" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <strong style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <BarChart3 size={15} />
            Diagnostics
          </strong>
          <label style={{ display: "flex", alignItems: "center", gap: 8, flexDirection: "row" }}>
            <input type="checkbox" checked={settings.analyticsEnabled} onChange={toggleAnalytics} />
            <span style={{ fontSize: 12 }}>
              Keep local usage analytics and crash logs to help improve Kibo. Off by default; everything stays on
              this device and is never uploaded.
            </span>
          </label>
          {settings.analyticsEnabled && analytics && (
            <div className="analytics-summary">
              <span>Captured {analytics.funnel.captured}</span>
              <span>Generated {analytics.funnel.generated}</span>
              <span>Inserted {analytics.funnel.inserted}</span>
              <span>Acceptance {analytics.acceptanceRate === null ? "—" : `${analytics.acceptanceRate}%`}</span>
              <button
                type="button"
                className="ghost"
                onClick={async () => setAnalytics(await window.kibo.clearAnalytics())}
              >
                Reset
              </button>
            </div>
          )}
        </div>

        {offlineNotice && <p className="notice">{offlineNotice}</p>}
      </section>
    );
  }

  return (
    <>
      {showOnboarding && (
        <Onboarding
          settings={settings}
          onSettingsChange={setSettings}
          onComplete={() => setShowOnboarding(false)}
        />
      )}
      <main className={`kibo-shell ${expanded ? "expanded" : "compact"} ${isConjuring ? "conjuring" : ""}`}>
      <section className="character-stage" aria-label="Kibo companion">
        {expanded && (
          <div className="drag-strip">
            <span>Kibo</span>
            <div className="window-buttons">
              <button type="button" onClick={() => setExpanded(false)} aria-label="Minimize Kibo">
                <Minimize2 size={14} />
              </button>
              <button type="button" onClick={() => window.kibo.quit()} aria-label="Quit Kibo">
                <X size={14} />
              </button>
            </div>
          </div>
        )}
        <button
          type="button"
          className="character-click-zone"
          onPointerDown={startDraggingKibo}
          onPointerMove={dragKibo}
          onPointerUp={stopDraggingKibo}
          onPointerCancel={stopDraggingKibo}
          onClick={tapKibo}
          onDoubleClick={openKibo}
          aria-label="Double-click Kibo"
          title="Double-click Kibo"
        >
          <KiboCharacter expression={expression} compact={compact} />
        </button>
        {readingContext && (
          <div
            className="reading-indicator"
            role="status"
            aria-live="polite"
            style={{
              position: "absolute",
              top: 6,
              left: "50%",
              transform: "translateX(-50%)",
              display: "flex",
              alignItems: "center",
              gap: 5,
              padding: "3px 9px",
              borderRadius: 999,
              fontSize: 11,
              fontWeight: 600,
              color: "#fff",
              background: "rgba(220, 38, 38, 0.92)",
              boxShadow: "0 2px 8px rgba(0,0,0,0.35)",
              zIndex: 50,
              pointerEvents: "none",
              whiteSpace: "nowrap"
            }}
          >
            <Eye size={12} />
            <span>Capturing text</span>
          </div>
        )}
        {expanded && (
          <>
            <div className="speech-bubble">
              <p>{speech}</p>
            </div>
            <div className="context-chip">
              {activeWindow.isMessaging ? `Messaging: ${compactTitle(activeWindow.title)}` : "Desktop companion"}
            </div>
          </>
        )}
      </section>

      {expanded && (
        <section className="interaction-panel">
          <nav className="tabs" aria-label="Kibo modes">
            <button
              className={activeTab === "reply" ? "active" : ""}
              type="button"
              onClick={() => setActiveTab("reply")}
            >
              <PenLine size={16} />
              Reply
            </button>
            <button
              className={activeTab === "learn" ? "active" : ""}
              type="button"
              onClick={() => setActiveTab("learn")}
            >
              <BookOpen size={16} />
              Learn
            </button>
            <button
              className={activeTab === "settings" ? "active" : ""}
              type="button"
              onClick={() => setActiveTab("settings")}
            >
              <Settings size={16} />
              Settings
            </button>
            <button
              className={activeTab === "account" ? "active" : ""}
              type="button"
              onClick={() => setActiveTab("account")}
            >
              <UserCircle size={16} />
              Account
            </button>
          </nav>
          {activeTab === "reply" && renderReplyTab()}
          {activeTab === "learn" && renderLearnTab()}
          {activeTab === "settings" && renderSettingsTab()}
          {activeTab === "account" && <AccountPanel />}
        </section>
      )}
      </main>
    </>
  );
}
