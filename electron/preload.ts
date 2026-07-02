import { contextBridge, ipcRenderer } from "electron";

type ReplyPayload = {
  person: string;
  relationship: string;
  tone: string;
  outcome: string;
  message: string;
  context: string;
  contextConfirmed?: boolean;
};

type ReadScreenContextResult = {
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

type ContextInspectionResult = {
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

type ContextSettings = {
  whitelist: string[];
  allowUpload: boolean;
};

type MessagePair = {
  incoming: string;
  reply: string;
  outcomeSignal?: "positive" | "neutral" | "negative";
  at: string;
};

type ContactStyleProfile = {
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

type LearnFromExamplesInput = {
  person: string;
  relationship?: string;
  text: string;
};

type LearnFromExamplesResult = {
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

contextBridge.exposeInMainWorld("kibo", {
  setExpanded: (expanded: boolean) => ipcRenderer.invoke("kibo:set-expanded", expanded),
  dragStart: (pointer: { x: number; y: number }) => ipcRenderer.send("kibo:drag-start", pointer),
  dragMove: (pointer: { x: number; y: number }) => ipcRenderer.send("kibo:drag-move", pointer),
  dragEnd: () => ipcRenderer.send("kibo:drag-end"),
  captureSelection: () => ipcRenderer.invoke("kibo:capture-selection"),
  copy: (text: string) => ipcRenderer.invoke("kibo:copy", text),
  paste: (text: string) => ipcRenderer.invoke("kibo:paste", text),
  getMemory: () => ipcRenderer.invoke("kibo:get-memory"),
  saveMemory: (memory: unknown) => ipcRenderer.invoke("kibo:save-memory", memory),
  getSettings: () => ipcRenderer.invoke("kibo:get-settings"),
  saveSettings: (payload: { apiKey?: string; model?: string }) => ipcRenderer.invoke("kibo:save-settings", payload),
  readScreenContext: (): Promise<ReadScreenContextResult> => ipcRenderer.invoke("kibo:read-screen-context"),
  getContextSettings: (): Promise<ContextSettings> => ipcRenderer.invoke("kibo:get-context-settings"),
  setContextSettings: (next: ContextSettings): Promise<ContextSettings> =>
    ipcRenderer.invoke("kibo:set-context-settings", next),
  listContactProfiles: (): Promise<ContactStyleProfile[]> => ipcRenderer.invoke("kibo:list-contact-profiles"),
  getContactProfile: (person: string): Promise<ContactStyleProfile | null> =>
    ipcRenderer.invoke("kibo:get-contact-profile", person),
  learnFromExamples: (input: LearnFromExamplesInput): Promise<LearnFromExamplesResult> =>
    ipcRenderer.invoke("kibo:learn-from-examples", input),
  deleteContactProfile: (person: string): Promise<boolean> =>
    ipcRenderer.invoke("kibo:delete-contact-profile", person),
  deleteAllProfiles: (): Promise<boolean> => ipcRenderer.invoke("kibo:delete-all-profiles"),
  normalizeContext: (text: string): Promise<ContextInspectionResult> => ipcRenderer.invoke("kibo:normalize-context", text),
  generateReplies: (payload: ReplyPayload) => ipcRenderer.invoke("kibo:generate-replies", payload),
  refineReply: (input: {
    reply: string;
    instruction: "shorter" | "longer" | "warmer" | "direct" | "grammar";
    person?: string;
    relationship?: string;
    tone?: string;
    context?: string;
  }) => ipcRenderer.invoke("kibo:refine-reply", input),
  suggestContext: (context: string) => ipcRenderer.invoke("kibo:suggest-context", context),
  recordEvent: (name: string, meta?: Record<string, string | number | boolean>) =>
    ipcRenderer.invoke("kibo:record-event", name, meta),
  getAnalytics: () => ipcRenderer.invoke("kibo:get-analytics"),
  clearAnalytics: () => ipcRenderer.invoke("kibo:clear-analytics"),
  recordReplyFeedback: (input: {
    person?: string;
    incoming?: string;
    reply: string;
    tone?: string;
    outcomeSignal: "positive" | "negative";
  }) => ipcRenderer.invoke("kibo:record-reply-feedback", input),
  completeOnboarding: () => ipcRenderer.invoke("kibo:complete-onboarding"),
  setAnalyticsEnabled: (enabled: boolean) => ipcRenderer.invoke("kibo:set-analytics-enabled", enabled),
  quit: () => ipcRenderer.invoke("kibo:quit"),
  onExpanded: (callback: (expanded: boolean) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, expanded: boolean) => callback(expanded);
    ipcRenderer.on("kibo:expanded", listener);
    return () => ipcRenderer.removeListener("kibo:expanded", listener);
  },
  onTransition: (callback: (expanded: boolean) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, expanded: boolean) => callback(expanded);
    ipcRenderer.on("kibo:transition", listener);
    return () => ipcRenderer.removeListener("kibo:transition", listener);
  },
  onOpenMenu: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on("kibo:open-menu", listener);
    return () => ipcRenderer.removeListener("kibo:open-menu", listener);
  },
  onCapturedContext: (callback: (text: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, text: string) => callback(text);
    ipcRenderer.on("kibo:captured-context", listener);
    return () => ipcRenderer.removeListener("kibo:captured-context", listener);
  },
  onActiveWindow: (callback: (payload: { title: string; isMessaging: boolean }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { title: string; isMessaging: boolean }) =>
      callback(payload);
    ipcRenderer.on("kibo:active-window", listener);
    return () => ipcRenderer.removeListener("kibo:active-window", listener);
  },
  onContextReadIndicator: (callback: (active: boolean) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, active: boolean) => callback(active);
    ipcRenderer.on("kibo:context-read-indicator", listener);
    return () => ipcRenderer.removeListener("kibo:context-read-indicator", listener);
  }
});

// Separate, minimal auth bridge. Only account state and auth actions are exposed —
// never tokens, which remain in the main process.
contextBridge.exposeInMainWorld("kiboAuth", {
  getState: () => ipcRenderer.invoke("kiboAuth:get-state"),
  signUp: (email: string, password: string) => ipcRenderer.invoke("kiboAuth:sign-up", { email, password }),
  signIn: (email: string, password: string) => ipcRenderer.invoke("kiboAuth:sign-in", { email, password }),
  signOut: () => ipcRenderer.invoke("kiboAuth:sign-out"),
  onState: (callback: (state: unknown) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: unknown) => callback(state);
    ipcRenderer.on("kiboAuth:state", listener);
    return () => ipcRenderer.removeListener("kiboAuth:state", listener);
  }
});

// Billing bridge. Exposes usage state + Stripe checkout/portal launchers. No
// Stripe keys cross this boundary — the main process opens URLs minted by Edge
// Functions. onUsage pushes fresh usage after a generate or a checkout return.
contextBridge.exposeInMainWorld("kiboBilling", {
  getUsage: () => ipcRenderer.invoke("kiboBilling:get-usage"),
  checkout: () => ipcRenderer.invoke("kiboBilling:checkout"),
  portal: () => ipcRenderer.invoke("kiboBilling:portal"),
  onUsage: (callback: (usage: unknown) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, usage: unknown) => callback(usage);
    ipcRenderer.on("kiboBilling:usage", listener);
    return () => ipcRenderer.removeListener("kiboBilling:usage", listener);
  }
});
