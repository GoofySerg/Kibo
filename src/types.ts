import type { UsageState } from "./billing/BillingContext";

export type KiboExpression =
  | "idle"
  | "happy"
  | "thinking"
  | "confused"
  | "screen"
  | "wave"
  | "celebrate"
  | "facepalm";

export type KiboContact = {
  relationship: string;
  notes: string[];
  lastTone?: string;
  phrases?: string[];
  typicalLength?: "short" | "medium" | "long";
  formality?: "casual" | "mixed" | "formal";
  lastUpdated?: string;
};

export type KiboMemory = {
  preferences: string[];
  favoriteTones: string[];
  writingSamples: string[];
  contacts: Record<string, KiboContact>;
};

export type KiboSettings = {
  model: string;
  hasApiKey: boolean;
  keyNeedsReentry: boolean;
  secureStorage: boolean;
  keyStorage: "encrypted" | "session-only";
  onboardingComplete: boolean;
  analyticsEnabled: boolean;
};

export type RefineInstruction = "shorter" | "longer" | "warmer" | "direct" | "grammar";

export type RefineReplyInput = {
  reply: string;
  instruction: RefineInstruction;
  person?: string;
  relationship?: string;
  tone?: string;
  context?: string;
};

export type RefineReplyResult = {
  ok: boolean;
  reply?: string;
  error?: string;
};

export type SuggestedContext = {
  relationship?: string;
  tone?: string;
  outcome?: string;
  summary?: string;
};

export type ReplyFeedbackInput = {
  person?: string;
  incoming?: string;
  reply: string;
  tone?: string;
  outcomeSignal: "positive" | "negative";
};

export type AnalyticsEvent = {
  name: string;
  at: string;
  meta?: Record<string, string | number | boolean>;
};

export type AnalyticsSnapshot = {
  enabled: boolean;
  since?: string;
  totals: Record<string, number>;
  funnel: {
    captured: number;
    generated: number;
    inserted: number;
  };
  acceptanceRate: number | null;
  recent: AnalyticsEvent[];
};

export type ApiKeyValidation = {
  valid: boolean;
  formatOk: boolean;
  reachedOpenAI: boolean;
  status: number;
  message: string;
};

export type SaveSettingsResult = KiboSettings & {
  keyValidation?: ApiKeyValidation;
};

export type ReplyPayload = {
  person: string;
  relationship: string;
  tone: string;
  outcome: string;
  message: string;
  context: string;
  contextConfirmed?: boolean;
};

export type ActiveWindowPayload = {
  title: string;
  isMessaging: boolean;
};

export type ReadScreenContextResult = {
  ok: boolean;
  source: "ocr" | "accessibility" | "clipboard" | "none";
  context: string;
  detectedMessage?: string;
  confidence?: number;
  debug?: {
    capturedTargetTitle?: string;
    captureType?: string;
    ocrChars?: number;
    cleanedChars?: number;
    messageCount?: number;
  };
  error?: string;
};

export type ContextInspectionResult = {
  normalizedContext: string;
  strategy: string;
  parsed: boolean;
  format: string;
  messageCount: number;
  participants: string[];
  latestMessage: string;
  estimatedTokens: number;
  confidence: number;
};

export type MessagePair = {
  incoming: string;
  reply: string;
  outcomeSignal?: "positive" | "neutral" | "negative";
  at: string;
};

export type ContactStyleProfile = {
  contactId: string;
  displayName?: string;
  aliases?: string[];
  app?: string;
  relationship?: string;
  preferredLength: "short" | "medium" | "long";
  emojiFrequency: "none" | "low" | "medium" | "high";
  tone: string[];
  directness?: "blunt" | "balanced" | "soft";
  vocabulary?: string[];
  commonPhrases?: string[];
  avgWordsPerMessage?: number;
  cadence?: string;
  exampleMessageCount?: number;
  source?: "examples" | "outcomes";
  successfulExamples: MessagePair[];
  unsuccessfulExamples: MessagePair[];
  updatedAt: string;
};

export type ContextSettings = {
  whitelist: string[];
  allowUpload: boolean;
};

export type LearnFromExamplesInput = {
  person: string;
  relationship?: string;
  text: string;
};

export type LearnFromExamplesResult = {
  ok: boolean;
  profile?: ContactStyleProfile;
  summary?: {
    totalMessages: number;
    yourMessages: number;
    theirMessages: number;
    format: string;
  };
  error?: string;
};

export type KiboApi = {
  setExpanded: (expanded: boolean) => Promise<boolean>;
  dragStart: (pointer: { x: number; y: number }) => void;
  dragMove: (pointer: { x: number; y: number }) => void;
  dragEnd: () => void;
  captureSelection: () => Promise<string>;
  copy: (text: string) => Promise<boolean>;
  paste: (text: string) => Promise<boolean>;
  getMemory: () => Promise<KiboMemory>;
  saveMemory: (memory: KiboMemory) => Promise<KiboMemory>;
  getSettings: () => Promise<KiboSettings>;
  saveSettings: (payload: { apiKey?: string; model?: string }) => Promise<SaveSettingsResult>;
  readScreenContext: () => Promise<ReadScreenContextResult>;
  getContextSettings: () => Promise<ContextSettings>;
  setContextSettings: (next: ContextSettings) => Promise<ContextSettings>;
  listContactProfiles: () => Promise<ContactStyleProfile[]>;
  getContactProfile: (person: string) => Promise<ContactStyleProfile | null>;
  learnFromExamples: (input: LearnFromExamplesInput) => Promise<LearnFromExamplesResult>;
  deleteContactProfile: (person: string) => Promise<boolean>;
  deleteAllProfiles: () => Promise<boolean>;
  normalizeContext: (text: string) => Promise<ContextInspectionResult>;
  generateReplies: (payload: ReplyPayload) => Promise<{
    replies: string[];
    fallbackReplies?: string[];
    offline: boolean;
    error?: string;
    blocked?: boolean;
    limitReached?: boolean;
    usage?: UsageState | null;
  }>;
  refineReply: (input: RefineReplyInput) => Promise<RefineReplyResult>;
  suggestContext: (context: string) => Promise<SuggestedContext>;
  recordEvent: (name: string, meta?: Record<string, string | number | boolean>) => Promise<boolean>;
  getAnalytics: () => Promise<AnalyticsSnapshot>;
  clearAnalytics: () => Promise<AnalyticsSnapshot>;
  recordReplyFeedback: (input: ReplyFeedbackInput) => Promise<boolean>;
  completeOnboarding: () => Promise<KiboSettings>;
  setAnalyticsEnabled: (enabled: boolean) => Promise<KiboSettings>;
  quit: () => Promise<void>;
  onExpanded: (callback: (expanded: boolean) => void) => () => void;
  onTransition: (callback: (expanded: boolean) => void) => () => void;
  onOpenMenu: (callback: () => void) => () => void;
  onCapturedContext: (callback: (text: string) => void) => () => void;
  onActiveWindow: (callback: (payload: ActiveWindowPayload) => void) => () => void;
  onContextReadIndicator: (callback: (active: boolean) => void) => () => void;
};
