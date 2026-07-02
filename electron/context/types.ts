// Shared types for the accessibility-first context-detection layer.
//
// These mirror the renderer-facing types in src/types.ts. The two files are kept
// in sync by hand because the renderer (ESM, tsconfig.json) and the main process
// (CommonJS, tsconfig.electron.json) compile separately and cannot import across
// the boundary — the same reason preload.ts already duplicates its payload types.

export type Message = {
  sender: string;
  text: string;
  timestamp?: string;
  isFromUser?: boolean; // best-effort "Me" vs the other person
};

export type ContextSource = "accessibility" | "adapter" | "ocr";

export type MessageContext = {
  appName: string;
  windowTitle: string;
  focusedElementText?: string;
  selectedText?: string;
  draftText?: string;
  surroundingMessages?: Message[];
  recipientName?: string;
  recipientHandle?: string;
  conversationTitle?: string;
  messageContainerName?: string;
  timestamp: string; // ISO
  source: ContextSource;
  adapterId?: string; // e.g. "discord", "generic-uia"
  confidence: number; // 0..1
};

export type ContextResult = {
  context: MessageContext | null;
  usedFallback: boolean;
  notWhitelisted?: boolean;
  reason?: string;
};

export type ContextSettings = {
  whitelist: string[]; // app ids (see apps.ts)
  allowUpload: boolean; // opt-in: include stored raw examples in OpenAI prompts
};

export type MessagePair = {
  incoming: string;
  reply: string;
  outcomeSignal?: "positive" | "neutral" | "negative";
  at: string; // ISO
};

export type ContactStyleProfile = {
  contactId: string; // stable hash of (handle|name)+app
  displayName?: string;
  aliases?: string[];
  app?: string;
  relationship?: string;
  preferredLength: "short" | "medium" | "long";
  emojiFrequency: "none" | "low" | "medium" | "high";
  tone: string[];
  directness?: "blunt" | "balanced" | "soft";
  // Style inferred from the conversation examples the user explicitly pasted.
  vocabulary?: string[]; // characteristic words the user tends to use
  commonPhrases?: string[]; // frequent openers / turns of phrase
  avgWordsPerMessage?: number;
  cadence?: string; // human-readable pacing summary, when timestamps are present
  exampleMessageCount?: number; // how many messages have been ingested
  source?: "examples" | "outcomes"; // how the profile was built
  successfulExamples: MessagePair[];
  unsuccessfulExamples: MessagePair[];
  updatedAt: string;
};

// What the renderer sends when the user accepts/sends a generated reply.
export type RecordReplyOutcomeInput = {
  person: string;
  app?: string;
  handle?: string;
  incoming: string;
  reply: string;
  tone?: string;
  outcomeSignal?: "positive" | "neutral" | "negative";
};

// A single message after the import parser has structured pasted/exported text.
export type IngestedMessage = {
  text: string;
  isFromUser: boolean; // best-effort: the user's own line vs the other person's
  timestamp?: string;
};

// Explicit, user-initiated learning: the user pastes a conversation with someone
// and Kibo analyses only that text. No passive/automatic reading.
export type IngestConversationInput = {
  person: string;
  app?: string;
  relationship?: string;
  messages: IngestedMessage[];
};

// Parameters the main process sends to the native helper over JSON-RPC.
export type GetMessageContextParams = {
  whitelist: string[];
  includeSurrounding: boolean;
};

// What the helper reports about itself.
export type HelperCapabilities = {
  platform: string;
  adapters: string[];
  version: string;
};

export type UiaTreeDumpResult = {
  path: string;
  rawTextIncluded: boolean;
  nodeCount: number;
  targetTitle?: string;
};

export type UiaTreeDumpHelperResponse = {
  ok: boolean;
  stage?: string;
  windowHandle?: number;
  windowTitle?: string;
  processId?: number;
  processName?: string;
  rawTextIncluded?: boolean;
  nodeCount?: number;
  tree?: unknown;
  error?: string;
};
