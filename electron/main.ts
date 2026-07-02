import {
  app,
  BrowserWindow,
  clipboard,
  desktopCapturer,
  globalShortcut,
  ipcMain,
  safeStorage,
  screen
} from "electron";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { LearningStore } from "./context/learningStore";
import { DEFAULT_WHITELIST } from "./context/apps";
import { logger } from "./logger";
import { AnalyticsStore } from "./analyticsStore";
import type { AnalyticsEventName, AnalyticsMeta } from "./analyticsStore";
import { errorReporter } from "./errorReporter";
import { registerAuth } from "./authIpc";
import { registerBilling } from "./billingIpc";
import {
  callOpenAIProxy,
  getUsageState,
  LimitReachedError,
  type UsageState
} from "./supabase/billingService";
import { getAccountState } from "./supabase/authService";
import type {
  ContactStyleProfile,
  ContextSettings,
  IngestConversationInput,
  IngestedMessage
} from "./context/types";

process.noDeprecation = true;
process.on("warning", () => {
  // Electron can emit warnings after the launcher console is gone. Ignore them
  // here so a closed pipe cannot surface as a main-process crash dialog.
});

type ActiveWindowInfo = {
  handle: number;
  title: string;
  isMessaging: boolean;
  bounds?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
};

type KiboContact = {
  relationship: string;
  notes: string[];
  lastTone?: string;
  phrases?: string[];
  typicalLength?: "short" | "medium" | "long";
  formality?: "casual" | "mixed" | "formal";
  lastUpdated?: string;
};

type KiboMemory = {
  preferences: string[];
  favoriteTones: string[];
  writingSamples: string[];
  contacts: Record<string, KiboContact>;
};

type KiboSettings = {
  model: string;
  encryptedApiKey?: string;
  context?: ContextSettings;
  // First-run wizard completion + a single opt-in diagnostics flag that governs
  // both local funnel analytics and local error logging. Both default to off/false.
  onboardingComplete?: boolean;
  analyticsEnabled?: boolean;
};

type ReplyPayload = {
  person: string;
  relationship: string;
  tone: string;
  outcome: string;
  message: string;
  context: string;
  contextConfirmed?: boolean;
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
  validation: ConversationValidation;
};

type ConversationValidationStatus = "likely" | "uncertain" | "invalid";

type ConversationValidation = {
  status: ConversationValidationStatus;
  score: number;
  message: string;
  reasons: string[];
  canConfirm: boolean;
};

type ParsedChatMessage = {
  sender: string;
  text: string;
  timestamp?: string;
  direction?: "incoming" | "outgoing" | "unknown";
};

type ParsedChatTranscript = {
  messages: ParsedChatMessage[];
  participants: string[];
  format: string;
  confidence: number;
  status: ConversationValidationStatus;
};

// Capture Text result. Deliberately self-contained and OCR-first; it does
// not depend on the native accessibility/UIA helper. See readScreenContext().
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

const COMPACT_SIZE = { width: 154, height: 164 };
const EXPANDED_SIZE = { width: 480, height: 730 };
const DEFAULT_MODEL = "gpt-5-mini";
const LEGACY_MODEL_ALIASES: Record<string, string> = {
  "gpt-5.4-mini": DEFAULT_MODEL
};
const MAX_COMPLETE_CONTEXT_CHARS = 9000;
const RECENT_CONTEXT_CHARS = 5600;
const OLDER_CONTEXT_CHARS = 2800;
const MAX_PARSED_MESSAGES = 220;
const MESSAGE_APP_PATTERN =
  /(whatsapp|telegram|signal|messenger|instagram|discord|slack|teams|gmail|outlook|linkedin|messages|imessage|inbox|chat|dm)/i;

let mainWindow: BrowserWindow | null = null;
let activeWindowPoller: NodeJS.Timeout | null = null;
let lastTargetWindow: ActiveWindowInfo | null = null;
let sessionApiKey = "";
const rendererDiagnostics: string[] = [];

// Active expand/collapse easing timer. Tracked so a drag (or a new animation)
// can cancel it — otherwise the easing loop keeps writing setBounds and fights
// the drag, which looks like spring-back/drift.
let boundsAnimationTimer: NodeJS.Timeout | null = null;

// Absolute anchor for an in-progress drag: the window origin and pointer
// position captured at drag start. Each move sets the window to
// anchor.window + (pointer - anchor.pointer), so the pointer is the single
// source of truth and clamped frames never desync the drag.
let dragAnchor: { pointerX: number; pointerY: number; winX: number; winY: number } | null = null;

const ALWAYS_ON_TOP_LEVEL = "screen-saver" as const;

// Windows can drop a window out of topmost ordering on focus changes, fullscreen
// apps, UAC/secure-desktop, and display reconfiguration. Re-assert on the events
// that tend to knock it loose so the overlay persists.
function reassertAlwaysOnTop() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }

  mainWindow.setAlwaysOnTop(true, ALWAYS_ON_TOP_LEVEL);
}

function cancelBoundsAnimation() {
  if (boundsAnimationTimer) {
    clearTimeout(boundsAnimationTimer);
    boundsAnimationTimer = null;
  }
}

// Privacy: by default we log only stage + sizes for the text-capture pipeline,
// never the message text itself. Set KIBO_DEBUG_RAW_TEXT=1 to also dump captured
// text to the console while debugging.
const DEBUG_RAW_TEXT = process.env.KIBO_DEBUG_RAW_TEXT === "1";

// Single, greppable log line per pipeline stage so the whole text-capture flow is
// transparent in the console without ever leaking raw message content.
function readLog(stage: string, detail = "") {
  logger.info(`[kibo-read] stage=${stage}${detail ? ` ${detail}` : ""}`);
}

const runtimeDir = path.join(app.getAppPath(), ".kibo-runtime");
const userDataDir = path.join(runtimeDir, "user-data");
const cacheDir = path.join(runtimeDir, "cache");
const sessionDataDir = path.join(runtimeDir, "session-data");
fs.mkdirSync(runtimeDir, { recursive: true });
fs.mkdirSync(userDataDir, { recursive: true });
fs.mkdirSync(cacheDir, { recursive: true });
fs.mkdirSync(sessionDataDir, { recursive: true });
app.commandLine.appendSwitch("disable-gpu-shader-disk-cache");
app.commandLine.appendSwitch("disk-cache-size", "1");
app.setPath("userData", userDataDir);
app.setPath("cache", cacheDir);
app.setPath("sessionData", sessionDataDir);

function defaultMemory(): KiboMemory {
  return {
    preferences: ["Likes replies that sound human, direct, and not too eager."],
    favoriteTones: ["Calm", "Boundary"],
    writingSamples: [],
    contacts: {}
  };
}

function userDataPath(fileName: string) {
  return path.join(app.getPath("userData"), fileName);
}

function readJson<T>(fileName: string, fallback: T): T {
  try {
    const filePath = userDataPath(fileName);
    if (!fs.existsSync(filePath)) {
      return fallback;
    }

    return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
  } catch {
    return fallback;
  }
}

function writeJson<T>(fileName: string, data: T) {
  fs.mkdirSync(app.getPath("userData"), { recursive: true });
  fs.writeFileSync(userDataPath(fileName), JSON.stringify(data, null, 2), "utf8");
}

function getMemory() {
  return readJson<KiboMemory>("memory.json", defaultMemory());
}

function saveMemory(memory: KiboMemory) {
  const trimmed: KiboMemory = {
    ...memory,
    preferences: memory.preferences.slice(0, 20),
    favoriteTones: memory.favoriteTones.slice(0, 12),
    writingSamples: memory.writingSamples.slice(-25)
  };

  writeJson("memory.json", trimmed);
  return trimmed;
}

function getSettings() {
  const settings = readJson<KiboSettings>("settings.json", { model: DEFAULT_MODEL });

  settings.model = normalizeModel(settings.model);

  delete (settings as KiboSettings & { plainApiKey?: string }).plainApiKey;

  return settings;
}

function normalizeModel(model?: string) {
  const trimmed = model?.trim() || DEFAULT_MODEL;
  return LEGACY_MODEL_ALIASES[trimmed] || trimmed;
}

function saveSettings(settings: KiboSettings) {
  writeJson("settings.json", settings);
}

function getContextSettings(): ContextSettings {
  const stored = getSettings().context;

  return {
    whitelist: Array.isArray(stored?.whitelist) ? stored!.whitelist : [...DEFAULT_WHITELIST],
    allowUpload: Boolean(stored?.allowUpload)
  };
}

function saveContextSettings(next: ContextSettings) {
  const settings = getSettings();
  const merged: ContextSettings = {
    whitelist: Array.isArray(next.whitelist) ? next.whitelist : [...DEFAULT_WHITELIST],
    allowUpload: Boolean(next.allowUpload)
  };

  saveSettings({ ...settings, context: merged });
  return merged;
}

const learningStore = new LearningStore();
const analyticsStore = new AnalyticsStore();

// Safe IPC send: the active-window poller and context reads run async, so a
// pending send can resolve after the window has been destroyed during quit.
// Optional chaining guards null but not a destroyed BrowserWindow, which would
// throw "Object has been destroyed".
function sendToRenderer(channel: string, ...args: unknown[]) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, ...args);
  }
}

// One-time migration of legacy memory.json contacts into encrypted style
// profiles. Only fills profiles that do not already exist, so it is safe to
// run every launch.
function migrateContactsToProfiles() {
  try {
    const memory = getMemory();
    for (const [name, contact] of Object.entries(memory.contacts || {})) {
      const contactId = learningStore.computeContactId(name);
      if (learningStore.read(contactId)) {
        continue;
      }

      learningStore.recordOutcome({
        person: name,
        incoming: "",
        reply: contact.phrases?.[0] || "",
        tone: contact.lastTone,
        outcomeSignal: "neutral"
      });
    }
  } catch (error) {
    logger.info(`[kibo-learning] contact migration skipped: ${(error as Error).message}`);
  }
}

// Abstract, non-identifying style guidance always safe to send. Raw stored
// example text is only appended when the user has opted in (allowUpload), so
// learned message history never leaves the device by default.
function buildContactStyleLines(person: string): string[] {
  if (!person.trim()) {
    return [];
  }

  const profile = learningStore.read(learningStore.computeContactId(person));
  if (!profile) {
    return [];
  }

  const lengthDetail =
    typeof profile.avgWordsPerMessage === "number" && profile.avgWordsPerMessage > 0
      ? ` (around ${profile.avgWordsPerMessage} words)`
      : "";
  const lines = [
    `Learned style for ${person} (from conversation examples the user provided): prefers ${profile.preferredLength}${lengthDetail} replies, ${profile.emojiFrequency} emoji use, ${profile.directness || "balanced"} directness.`
  ];

  if (profile.tone.length) {
    lines.push(`Tones that work with ${person}: ${profile.tone.join(", ")}.`);
  }

  if (profile.commonPhrases?.length) {
    lines.push(`Phrasing the user tends to use with ${person}: ${profile.commonPhrases.join(", ")}.`);
  }

  if (profile.vocabulary?.length) {
    lines.push(`Words the user often uses with ${person}: ${profile.vocabulary.join(", ")}.`);
  }

  if (profile.cadence) {
    lines.push(`Pacing with ${person}: ${profile.cadence}.`);
  }

  if (getContextSettings().allowUpload && profile.successfulExamples.length) {
    const examples = profile.successfulExamples
      .slice(-2)
      .map((example) => example.reply)
      .filter(Boolean);
    if (examples.length) {
      lines.push(`Examples of replies that landed well with ${person}: ${examples.join(" | ")}`);
    }
  }

  return lines;
}

// Set when a stored key exists but cannot be decrypted in this runtime (e.g. it
// was encrypted under a different OS profile / the legacy runtime's master key).
// Surfaced through publicSettings so the UI can ask for re-entry instead of
// silently dropping to offline replies forever.
let apiKeyDecryptFailed = false;

function clearStoredApiKey() {
  const settings = getSettings();

  if (settings.encryptedApiKey) {
    delete settings.encryptedApiKey;
    saveSettings(settings);
  }
}

function getApiKey() {
  if (process.env.OPENAI_API_KEY) {
    return process.env.OPENAI_API_KEY;
  }

  if (sessionApiKey) {
    return sessionApiKey;
  }

  const settings = getSettings();

  if (settings.encryptedApiKey && safeStorage.isEncryptionAvailable()) {
    try {
      const key = safeStorage.decryptString(Buffer.from(settings.encryptedApiKey, "base64"));
      apiKeyDecryptFailed = false;
      return key;
    } catch (error) {
      // The stored key was encrypted under a different OS profile or app runtime
      // and cannot be decrypted here. Drop the unusable blob so the app stops
      // reporting a phantom key and prompts the user to re-enter it.
      apiKeyDecryptFailed = true;
      logger.info(
        `[kibo-openai] stored API key could not be decrypted (${(error as Error).message}); clearing it for re-entry.`
      );
      clearStoredApiKey();
      return "";
    }
  }

  return "";
}

function setApiKey(apiKey: string) {
  const settings = getSettings();
  const trimmed = apiKey.trim();

  delete settings.encryptedApiKey;
  delete (settings as KiboSettings & { plainApiKey?: string }).plainApiKey;
  sessionApiKey = "";
  apiKeyDecryptFailed = false;

  if (trimmed && safeStorage.isEncryptionAvailable()) {
    settings.encryptedApiKey = safeStorage.encryptString(trimmed).toString("base64");
  } else if (trimmed) {
    sessionApiKey = trimmed;
  }

  saveSettings(settings);
}

function publicSettings() {
  // Resolve the key first: getApiKey() updates apiKeyDecryptFailed and clears an
  // unusable stored key as a side effect, so read it before the flag.
  const hasApiKey = Boolean(getApiKey());
  const settings = getSettings();

  return {
    model: settings.model || DEFAULT_MODEL,
    hasApiKey,
    keyNeedsReentry: apiKeyDecryptFailed && !hasApiKey,
    secureStorage: safeStorage.isEncryptionAvailable(),
    keyStorage: safeStorage.isEncryptionAvailable() ? "encrypted" : "session-only",
    onboardingComplete: Boolean(settings.onboardingComplete),
    analyticsEnabled: Boolean(settings.analyticsEnabled)
  };
}

function analyticsEnabled() {
  return Boolean(getSettings().analyticsEnabled);
}

function createWindow() {
  const workArea = screen.getPrimaryDisplay().workArea;

  mainWindow = new BrowserWindow({
    width: COMPACT_SIZE.width,
    height: COMPACT_SIZE.height,
    x: workArea.x + workArea.width - COMPACT_SIZE.width - 28,
    y: workArea.y + workArea.height - COMPACT_SIZE.height - 28,
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    alwaysOnTop: true,
    skipTaskbar: false,
    hasShadow: false,
    backgroundColor: "#00000000",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.setAlwaysOnTop(true, ALWAYS_ON_TOP_LEVEL);
  // Keep the overlay topmost and on-screen across the lifecycle events that
  // Windows uses to silently drop topmost ordering (focus loss, another app
  // going fullscreen, the window being shown/restored).
  mainWindow.on("blur", reassertAlwaysOnTop);
  mainWindow.on("show", reassertAlwaysOnTop);
  mainWindow.on("restore", reassertAlwaysOnTop);
  mainWindow.webContents.on("console-message", (_event, level, message) => {
    rendererDiagnostics.push(`[${level}] ${message}`);
  });
  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    rendererDiagnostics.push(`render-process-gone: ${details.reason}`);
  });

  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(path.join(__dirname, "..", "dist-renderer", "index.html"));
  }

  runSmokeTestIfRequested();
}

function runSmokeTestIfRequested() {
  if (!process.env.KIBO_SMOKE_TEST) {
    return;
  }

  if (!mainWindow) {
    return;
  }

  mainWindow.webContents.once("did-finish-load", () => {
    setTimeout(async () => {
      if (!mainWindow) {
        return;
      }

      const compactImage = await mainWindow.webContents.capturePage();
      setExpanded(true);
      await new Promise((resolve) => setTimeout(resolve, 1400));
      const expandedImage = await mainWindow.webContents.capturePage();
      const domState = await mainWindow.webContents.executeJavaScript(`
        (async () => {
          const conversationFixtures = [
            await window.kibo.normalizeContext("30/05/2026, 14:11 - Alex: So are you ignoring me?\\n30/05/2026, 14:12 - Me: No, I was working.\\n30/05/2026, 14:13 - Alex: Okay, can we talk later?"),
            await window.kibo.normalizeContext("Alex\\nToday at 2:11 PM\\nSo are you ignoring me?\\nMe\\nToday at 2:12 PM\\nNo, I was working.\\nAlex\\nToday at 2:13 PM\\nOkay, can we talk later?"),
            await window.kibo.normalizeContext("Alex: Can you cover my shift?\\nMe: I cannot today.\\nAlex: Please? I really need help."),
            await window.kibo.normalizeContext("Alex - Why did you say that about me?\\nMe - I did not mean it that way.\\nAlex - It still hurt."),
            await window.kibo.normalizeContext("Alex\\nSo are you ignoring me?\\nMe\\nNo, I needed time to think.\\nAlex\\nOkay, I get that.")
          ];
          const validationFixtures = {
            obviousChat: await window.kibo.normalizeContext("Alex: Can you cover my shift?\\nMe: I cannot today.\\nAlex: Please? I really need help."),
            ambiguousText: await window.kibo.normalizeContext("can confirm tomorrow?\\nmeeting notes"),
            nonMessageText: await window.kibo.normalizeContext("Settings\\nAccount\\nPrivacy\\nNotifications\\nTerms of service\\nSubscribe to newsletter"),
            paragraphMessage: await window.kibo.normalizeContext("yeah that makes sense tbh, I just don’t know how to respond without sounding dry"),
            multilineParagraphMessage: await window.kibo.normalizeContext("Bro I was literally thinking about that yesterday\\nbut I didn’t wanna say anything yet"),
            longParagraphMessage: await window.kibo.normalizeContext("I get what you mean. It’s just been a weird week and I haven’t really known what to say."),
            oneWordOk: await window.kibo.normalizeContext("ok"),
            oneWordLmao: await window.kibo.normalizeContext("lmao"),
            timestampNearby: await window.kibo.normalizeContext("12:45 PM\\nyeah I can do that after work\\nYesterday"),
            usernameWithMessage: await window.kibo.normalizeContext("Goofy-Serg\\n31/03/2026 19:08\\nyo i cant snitch u gotta find out for urself"),
            lineBreakMessage: await window.kibo.normalizeContext("I was literally thinking about that yesterday\\nbut I didnt wanna say anything yet\\nso idk maybe tomorrow?"),
            linkMessage: await window.kibo.normalizeContext("wait send me that link again https://example.com because I lost it lol"),
            whatsappOcr: await window.kibo.normalizeContext("Meet me at 14;00 00:04 Connolly 00:04 Ok 08:33 u Monday\\nU coming badminton today 12:03 Badminton is 13 euro on\\nSaturday 12:35 Damn Ok ill send u it 12:36 u +353 85 727\\n8880 NBrandon Liu U coming badminton today I dont think\\nso im dying 12:36 u Me and Harry are going on Wednesday"),
            discordOcr: await window.kibo.normalizeContext("Goofy-Serg 31/03/202619:08 Who was it max23 31/03/2026\\n19:08 yo i cant snitch u gotta find out for urself Goofy-Serg\\n31/03/202619:09 Was it like rn ?? No way i didnt notice\\nmax23 31/03/2026 19:09 like sunday i think 05 April 2026\\nGoofy-Serg 05/04/2026 21:24 yo max can u slide me your"),
            uiOnlyPromptBlock: await window.kibo.normalizeContext("Search\\nAdd friend\\nMessage #general\\nonline\\ntyping…\\nYesterday\\n12:45 PM\\nReply\\nCopy text\\nDelete message")
          };
          const reparsedFixture = await window.kibo.normalizeContext(conversationFixtures[4].normalizedContext);
          // Explicit learning import: structure a pasted conversation, analyse it, then
          // clean up so the smoke run does not leave a profile behind.
          const learnFixture = await window.kibo.learnFromExamples({
            person: "__SmokeContact__",
            relationship: "friend",
            text: "Alex: hey are we still on for tonight?\\nMe: yeah! see you at 7 🙂\\nAlex: cool, where?\\nMe: the usual spot, i'll grab us a table"
          });
          await window.kibo.deleteContactProfile("__SmokeContact__");
          return {
            title: document.title,
            bodyText: document.body.innerText.slice(0, 500),
            rootChildren: document.getElementById('root')?.children.length || 0,
            canvasCount: document.querySelectorAll('canvas').length,
            shellClass: document.querySelector('.kibo-shell')?.className || '',
            bodyBackground: getComputedStyle(document.body).backgroundColor,
            contextSettings: await window.kibo.getContextSettings(),
            conversationFixtures,
            validationFixtures,
            reparsedFixture,
            learnFixture
          };
        })()
      `);
      const domStateWithApiValidation = {
        ...domState,
        apiValidationFixtures: {
          likely: normalizeValidationFromApi(
            "{\"status\":\"likely\",\"score\":91,\"message\":\"Looks like chat.\",\"reasons\":[\"user-generated messages\"],\"canConfirm\":false}",
            domState.validationFixtures.paragraphMessage.validation
          ),
          invalid: normalizeValidationFromApi(
            "{\"status\":\"invalid\",\"score\":5,\"message\":\"This does not look like a conversation. Paste or screenshot messages to generate a reply.\",\"reasons\":[\"navigation labels only\"],\"canConfirm\":false}",
            domState.validationFixtures.paragraphMessage.validation
          ),
          unreadableFallback: normalizeValidationFromApi("not json", domState.validationFixtures.nonMessageText.validation)
        }
      };
      const compactStats = imageStats(compactImage);
      const expandedStats = imageStats(expandedImage);

      const artifactsDir = path.join(app.getAppPath(), "artifacts");
      fs.mkdirSync(artifactsDir, { recursive: true });
      fs.writeFileSync(path.join(artifactsDir, "kibo-smoke-compact.png"), compactImage.toPNG());
      fs.writeFileSync(path.join(artifactsDir, "kibo-smoke-expanded.png"), expandedImage.toPNG());
      fs.writeFileSync(
        path.join(artifactsDir, "kibo-smoke.json"),
        JSON.stringify({ compactStats, expandedStats, domState: domStateWithApiValidation, rendererDiagnostics }, null, 2),
        "utf8"
      );

      app.quit();
    }, 1800);
  });
}

function imageStats(image: Electron.NativeImage) {
  const bitmap = image.toBitmap();
  let visiblePixels = 0;
  let colorPixels = 0;

  for (let index = 0; index < bitmap.length; index += 4) {
    if (bitmap[index] > 12 || bitmap[index + 1] > 12 || bitmap[index + 2] > 12) {
      colorPixels += 1;
    }
    if (bitmap[index + 3] > 8) {
      visiblePixels += 1;
    }
  }

  return { ...image.getSize(), visiblePixels, colorPixels };
}

function clampWindowBounds(bounds: Electron.Rectangle, workArea = screen.getDisplayMatching(bounds).workArea): Electron.Rectangle {
  const maxX = workArea.x + Math.max(0, workArea.width - bounds.width);
  const maxY = workArea.y + Math.max(0, workArea.height - bounds.height);

  return {
    ...bounds,
    x: Math.min(Math.max(bounds.x, workArea.x), maxX),
    y: Math.min(Math.max(bounds.y, workArea.y), maxY)
  };
}

function clampMainWindowToVisibleWorkArea() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }

  const current = mainWindow.getBounds();
  mainWindow.setBounds(clampWindowBounds(current), false);
}

function setExpanded(expanded: boolean) {
  if (!mainWindow) {
    return;
  }

  const current = mainWindow.getBounds();
  const next = expanded ? EXPANDED_SIZE : COMPACT_SIZE;
  const workArea = screen.getDisplayMatching(current).workArea;
  const clamped = clampWindowBounds({ x: current.x, y: current.y, ...next }, workArea);

  mainWindow.webContents.send("kibo:transition", expanded);
  animateWindowBounds(clamped, () => {
    mainWindow?.webContents.send("kibo:expanded", expanded);
  });
  mainWindow.showInactive();
}

function easeOutCubic(value: number) {
  return 1 - Math.pow(1 - value, 3);
}

function animateWindowBounds(target: Electron.Rectangle, onDone?: () => void) {
  if (!mainWindow) {
    return;
  }

  // Supersede any in-flight animation so two easing loops never write bounds at
  // once, and so a stale collapse/expand cannot fight a fresh transition.
  cancelBoundsAnimation();

  const start = mainWindow.getBounds();
  const duration = 260;
  const startedAt = Date.now();

  const tick = () => {
    boundsAnimationTimer = null;

    // A drag that began mid-animation owns the window now; abandon the easing.
    if (!mainWindow || dragAnchor) {
      return;
    }

    const progress = Math.min(1, (Date.now() - startedAt) / duration);
    const eased = easeOutCubic(progress);
    const nextBounds = {
      x: Math.round(start.x + (target.x - start.x) * eased),
      y: Math.round(start.y + (target.y - start.y) * eased),
      width: Math.round(start.width + (target.width - start.width) * eased),
      height: Math.round(start.height + (target.height - start.height) * eased)
    };

    mainWindow.setBounds(nextBounds, false);

    if (progress < 1) {
      boundsAnimationTimer = setTimeout(tick, 16);
      return;
    }

    mainWindow.setBounds(target, false);
    onDone?.();
  };

  tick();
}

function runPowerShell(script: string) {
  return new Promise<string>((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script],
      { windowsHide: true, timeout: 3500 },
      (error, stdout) => {
        resolve(error ? "" : stdout.trim());
      }
    );
  });
}

function runPowerShellFile(scriptPath: string, args: string[] = []) {
  return new Promise<string>((resolve) => {
    execFile(
      "powershell.exe",
      // -Sta: WinRT requires Single-Threaded Apartment; PowerShell defaults to MTA which breaks WinRT calls.
      ["-Sta", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath, ...args],
      { windowsHide: true, timeout: 20000 },
      (error, stdout, stderr) => {
        if (stderr?.trim()) logger.info(`[kibo-ocr] ${stderr.trim()}`);
        resolve(error ? "" : stdout.trim());
      }
    );
  });
}

function scaleImageForOcr(image: Electron.NativeImage) {
  const size = image.getSize();
  const largest = Math.max(size.width, size.height);

  if (!largest) {
    return image;
  }

  const scale = Math.min(2, 2400 / largest);

  if (scale <= 1.05) {
    return image;
  }

  return image.resize({
    width: Math.round(size.width * scale),
    height: Math.round(size.height * scale),
    quality: "best"
  });
}

async function ocrImage(image: Electron.NativeImage): Promise<string> {
  const buffer = scaleImageForOcr(image).toPNG();
  const tempDir = path.join(runtimeDir, "ocr-temp");
  fs.mkdirSync(tempDir, { recursive: true });
  const ts = Date.now();
  const imagePath = path.join(tempDir, `capture-${ts}.png`);
  const scriptPath = path.join(tempDir, `ocr-${ts}.ps1`);

  // Uses Windows.Media.Ocr (Windows 10/11 built-in) — screenshot stays on-device, never sent to any API.
  // Await uses reflection to call AsTask<T> because PowerShell 5.1 cannot reliably resolve generic
  // extension methods as instance calls even when System.Runtime.WindowsRuntime is loaded.
  const ocrScript = [
    "param([string]$imagePath)",
    "$ErrorActionPreference = 'Stop'",
    "try {",
    "    Add-Type -AssemblyName System.Runtime.WindowsRuntime",
    "    $null = [Windows.Media.Ocr.OcrEngine, Windows.Media.Ocr, ContentType=WindowsRuntime]",
    "    $null = [Windows.Media.Ocr.OcrResult, Windows.Media.Ocr, ContentType=WindowsRuntime]",
    "    $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]",
    "    $null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType=WindowsRuntime]",
    "    $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]",
    "    $null = [Windows.Storage.FileAccessMode, Windows.Storage, ContentType=WindowsRuntime]",
    "    $null = [Windows.Storage.Streams.IRandomAccessStream, Windows.Storage.Streams, ContentType=WindowsRuntime]",
    "    $ocrAwait = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1",
    "    function AwaitTyped { param([object]$Op, [type]$ResultType); $task = $ocrAwait.MakeGenericMethod($ResultType).Invoke($null, @($Op)); $task.Wait(-1) | Out-Null; return $task.Result }",
    "    $abs = [System.IO.Path]::GetFullPath($imagePath)",
    "    $file = AwaitTyped ([Windows.Storage.StorageFile]::GetFileFromPathAsync($abs)) ([Windows.Storage.StorageFile])",
    "    $stream = AwaitTyped ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])",
    "    $decoder = AwaitTyped ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])",
    "    $bitmap = AwaitTyped ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])",
    "    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()",
    "    if ($null -eq $engine) {",
    "        $null = [Windows.Globalization.Language, Windows.Globalization, ContentType=WindowsRuntime]",
    "        $lang = [Windows.Globalization.Language]::new('en-US')",
    "        $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)",
    "    }",
    "    if ($null -eq $engine) { [Console]::Error.WriteLine('OCR engine unavailable'); exit 0 }",
    "    $result = AwaitTyped ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])",
    "    Write-Output $result.Text",
    "} catch {",
    "    [Console]::Error.WriteLine($_.Exception.ToString())",
    "    exit 0",
    "}"
  ].join("\r\n");

  try {
    fs.writeFileSync(imagePath, buffer);
    fs.writeFileSync(scriptPath, ocrScript, "utf8");
    return await runPowerShellFile(scriptPath, [imagePath]);
  } finally {
    try { fs.unlinkSync(imagePath); } catch {}
    try { fs.unlinkSync(scriptPath); } catch {}
  }
}

async function getActiveWindowInfo(): Promise<ActiveWindowInfo | null> {
  const script = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class Win32 {
  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")]
  public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
}
public struct RECT {
  public int Left;
  public int Top;
  public int Right;
  public int Bottom;
}
"@
$handle = [Win32]::GetForegroundWindow()
$title = New-Object System.Text.StringBuilder 512
[void][Win32]::GetWindowText($handle, $title, $title.Capacity)
$rect = New-Object RECT
[void][Win32]::GetWindowRect($handle, [ref]$rect)
[pscustomobject]@{
  handle = $handle.ToInt64()
  title = $title.ToString()
  bounds = @{
    x = $rect.Left
    y = $rect.Top
    width = [Math]::Max(0, $rect.Right - $rect.Left)
    height = [Math]::Max(0, $rect.Bottom - $rect.Top)
  }
} | ConvertTo-Json -Compress
`;

  const output = await runPowerShell(script);

  try {
    const parsed = JSON.parse(output) as {
      handle: number;
      title: string;
      bounds?: { x: number; y: number; width: number; height: number };
    };
    const isMessaging = MESSAGE_APP_PATTERN.test(parsed.title || "");
    return { ...parsed, isMessaging };
  } catch {
    return null;
  }
}

async function sendKeysToWindow(handle: number, keys: string) {
  const safeHandle = Number(handle || 0);
  const safeKeys = String(keys).replace(/'/g, "''");
  const script = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class Win32 {
  [DllImport("user32.dll")]
  public static extern bool SetForegroundWindow(IntPtr hWnd);
}
"@
$handle = [IntPtr]${safeHandle}
if ($handle -ne [IntPtr]::Zero) {
  [void][Win32]::SetForegroundWindow($handle)
  Start-Sleep -Milliseconds 120
}
$shell = New-Object -ComObject WScript.Shell
$shell.SendKeys('${safeKeys}')
`;

  await runPowerShell(script);
}

async function captureSelectedText() {
  const target = lastTargetWindow || (await getActiveWindowInfo());
  const before = clipboard.readText();

  if (target?.handle) {
    await sendKeysToWindow(target.handle, "^c");
    await new Promise((resolve) => setTimeout(resolve, 220));
  }

  const after = clipboard.readText();
  return after !== before ? after.trim() : "";
}

async function pasteText(text: string) {
  const trimmed = text.trim();
  if (!trimmed) {
    return false;
  }

  clipboard.writeText(trimmed);

  if (lastTargetWindow?.handle) {
    await sendKeysToWindow(lastTargetWindow.handle, "^v");
    return true;
  }

  return false;
}

function startActiveWindowWatcher() {
  activeWindowPoller = setInterval(async () => {
    const active = await getActiveWindowInfo();

    if (!active || active.title === "Kibo") {
      return;
    }

    if (active.isMessaging) {
      lastTargetWindow = active;
    }

    sendToRenderer("kibo:active-window", active);
  }, 1800);
}

function extractOutputText(data: unknown): string {
  const response = data as {
    output_text?: string;
    output?: Array<{ content?: Array<{ type?: string; text?: string }> }>;
  };

  if (response.output_text) {
    return response.output_text.trim();
  }

  const chunks: string[] = [];
  for (const item of response.output || []) {
    for (const content of item.content || []) {
      if (content.type === "output_text" && content.text) {
        chunks.push(content.text);
      }
    }
  }

  return chunks.join("\n").trim();
}

function kiboInstructions(memory: KiboMemory) {
  return [
    "You are Kibo, a tiny desktop AI companion, not a generic chatbot.",
    "Personality: warm, friendly, slightly sarcastic, encouraging without being sugary, opinionated in small human ways.",
    "Keep answers concise unless the user asks for depth. Make jokes occasionally, not constantly.",
    "For message replies, help the user sound emotionally intelligent and natural.",
    "Authenticity rules: avoid corporate polish, therapy-speak overload, canned AI phrases, and perfect paragraph symmetry.",
    "Prefer short, sendable replies with a few human imperfections: direct wording, simple contractions, and no dramatic over-explaining.",
    "Ask clarifying questions when the relationship, tone, or desired outcome is missing.",
    "Never claim to see the screen unless the app explicitly provides selected text or active window title.",
    `Known user preferences: ${memory.preferences.join("; ") || "none yet"}.`,
    `Favorite tone styles: ${memory.favoriteTones.join(", ") || "none yet"}.`,
    `Recent writing samples: ${memory.writingSamples.slice(-5).join(" | ") || "none yet"}.`
  ].join("\n");
}

class OpenAIRequestError extends Error {
  status: number;
  code?: string;
  type?: string;

  constructor(message: string, status: number, code?: string, type?: string) {
    super(message);
    this.name = "OpenAIRequestError";
    this.status = status;
    this.code = code;
    this.type = type;
  }
}


// gpt-5*/o-series are reasoning models: reasoning tokens are drawn from
// max_output_tokens, so they need a generous budget and benefit from low effort
// for a latency-sensitive task like short reply drafting. Sending `reasoning` to
// a non-reasoning model (e.g. gpt-4.1-mini) is rejected, so gate it by model.
function isReasoningModel(model: string) {
  return /^(gpt-5|o\d)/i.test(model.trim());
}

// Most-recent usage snapshot returned by the hosted proxy. The generate IPC
// handler reads it to push fresh usage to the renderer after a metered call.
let lastProxyUsage: UsageState | null = null;

// Routes a request through the hosted, gated proxy for users without a personal
// key. Throws LimitReachedError when the monthly cap is hit so the caller can show
// the paywall, or NO_API_KEY (from callOpenAIProxy) when nobody is signed in.
async function callOpenAIViaProxy(
  input: unknown,
  maxOutputTokens: number,
  kind: "generate" | "assist"
): Promise<string> {
  const instructions = kiboInstructions(getMemory());
  const reasoning = isReasoningModel(normalizeModel(getSettings().model));
  const result = await callOpenAIProxy({ kind, input, instructions, maxOutputTokens, reasoning });
  if (result.usage) {
    lastProxyUsage = result.usage;
  }
  const text = extractOutputText(result.data);
  if (!text) {
    throw new OpenAIRequestError("OpenAI returned no reply text.", 200, "empty_response");
  }
  return text;
}

async function callOpenAIInput(
  input: unknown,
  maxOutputTokens = 1500,
  fallbackModels: string[] = [],
  options: { kind?: "generate" | "assist" } = {}
) {
  const apiKey = getApiKey();

  // Safe diagnostics only: never log the key itself or message contents.
  const inputChars = typeof input === "string" ? input.length : JSON.stringify(input).length;
  logger.info(
    `[kibo-openai] prepare apiKey=${apiKey ? "present" : "missing"} input~${inputChars}chars (~${Math.ceil(
      inputChars / 4
    )} est tokens) maxOut=${maxOutputTokens}`
  );

  if (!apiKey) {
    // No personal key → use the hosted, gated proxy (supplies the server-side key
    // and enforces the monthly limit). If not signed in, this throws NO_API_KEY
    // and the caller falls back to offline replies exactly as before.
    return callOpenAIViaProxy(input, maxOutputTokens, options.kind ?? "assist");
  }

  const settings = getSettings();
  const memory = getMemory();
  const modelCandidates = [normalizeModel(settings.model), ...fallbackModels.map(normalizeModel)].filter(
    (model, index, models) => model && models.indexOf(model) === index
  );
  let lastError: OpenAIRequestError | null = null;

  for (const model of modelCandidates) {
    const reasoning = isReasoningModel(model);
    logger.info(`[kibo-openai] request model=${model} reasoning=${reasoning} (attempting)`);

    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model,
        instructions: kiboInstructions(memory),
        input,
        max_output_tokens: maxOutputTokens,
        store: false,
        ...(reasoning ? { reasoning: { effort: "low" } } : {})
      })
    });

    if (response.ok) {
      const data = await response.json() as {
        output_text?: string;
        output?: Array<{ content?: Array<{ type?: string; text?: string }> }>;
        usage?: { input_tokens?: number; output_tokens?: number; total_tokens?: number };
        status?: string;
        incomplete_details?: { reason?: string };
      };
      const u = data.usage;
      if (u) {
        logger.info(`[kibo-tokens] model=${model} in=${u.input_tokens ?? "?"} out=${u.output_tokens ?? "?"} total=${u.total_tokens ?? "?"}`);
      }

      const text = extractOutputText(data);
      if (text) {
        logger.info(`[kibo-openai] success model=${model} status=${data.status ?? "completed"} responseLength=${text.length}`);
        return text;
      }

      // 200 but no text. For a reasoning model this usually means the budget was
      // spent on reasoning (status "incomplete"). Record it and try the next
      // candidate (e.g. a non-reasoning fallback) rather than failing outright.
      const reason = data.incomplete_details?.reason || data.status || "empty output";
      logger.info(`[kibo-openai] empty/incomplete model=${model} status=${data.status ?? "?"} reason=${reason}`);
      lastError = new OpenAIRequestError(
        `OpenAI returned no reply text (${reason}).`,
        200,
        "empty_response"
      );
      continue;
    }

    lastError = await parseOpenAIError(response);
    logger.info(`[kibo-openai] http-error model=${model} status=${lastError.status} type=${lastError.type ?? "?"} code=${lastError.code ?? "?"}`);

    if (!isModelFallbackError(lastError)) {
      throw lastError;
    }
  }

  throw lastError || new Error("OpenAI request failed.");
}

async function parseOpenAIError(response: Response) {
  const raw = await response.text();

  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string; code?: string; type?: string } };
    return new OpenAIRequestError(
      parsed.error?.message || `OpenAI request failed with ${response.status}`,
      response.status,
      parsed.error?.code,
      parsed.error?.type
    );
  } catch {
    return new OpenAIRequestError(raw || `OpenAI request failed with ${response.status}`, response.status);
  }
}

function isModelFallbackError(error: OpenAIRequestError) {
  const text = `${error.message} ${error.code || ""} ${error.type || ""}`.toLowerCase();
  return (
    (error.status === 400 || error.status === 404) &&
    (text.includes("model") ||
      text.includes("input_image") ||
      text.includes("image input") ||
      text.includes("unsupported") ||
      text.includes("does not exist"))
  );
}

function userFacingOpenAIError(error: unknown) {
  const message = String((error as Error).message || error);
  const code = (error as OpenAIRequestError).code || "";
  const status = (error as OpenAIRequestError).status || 0;
  const lower = `${message} ${code}`.toLowerCase();

  if (lower.includes("no_api_key")) {
    return apiKeyDecryptFailed
      ? "Your saved OpenAI key could not be decrypted on this machine. Re-enter it in Settings."
      : "No OpenAI API key is saved. Add your key in Settings.";
  }

  if (status === 401 || lower.includes("invalid_api_key") || lower.includes("incorrect api key")) {
    return "OpenAI rejected the API key. Re-save a fresh key in Settings.";
  }

  if (lower.includes("insufficient_quota") || lower.includes("quota") || lower.includes("billing")) {
    return "OpenAI says this project has no available API quota yet. Check that credits/billing are attached to the same project as this API key.";
  }

  if (status === 429 || lower.includes("rate limit")) {
    return "OpenAI rate-limited the request. Wait a moment and try again.";
  }

  if (lower.includes("model")) {
    return `OpenAI rejected the selected model. Kibo tried the fallback model ${DEFAULT_MODEL}, but the request still failed.`;
  }

  return message.length > 260 ? `${message.slice(0, 257)}...` : message;
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  const cleaned = text
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```$/i, "")
    .trim();

  try {
    return JSON.parse(cleaned) as Record<string, unknown>;
  } catch {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (!match) {
      return null;
    }

    try {
      return JSON.parse(match[0]) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
}

function normalizeValidationFromApi(raw: string, localValidation: ConversationValidation): ConversationValidation {
  const parsed = parseJsonObject(raw);

  if (!parsed) {
    return {
      ...localValidation,
      status: localValidation.status === "invalid" ? "uncertain" : localValidation.status,
      message:
        localValidation.status === "invalid"
          ? "OpenAI could not cleanly classify this text. Confirm that it is a conversation before generating a reply."
          : localValidation.message,
      canConfirm: true,
      reasons: ["OpenAI returned an unreadable validation response.", ...localValidation.reasons].slice(0, 4)
    };
  }

  const rawStatus = String(parsed.status || parsed.classification || "").toLowerCase();
  const status: ConversationValidationStatus =
    rawStatus === "invalid" || rawStatus === "not_messages" || rawStatus === "not_conversation"
      ? "invalid"
      : rawStatus === "uncertain" || rawStatus === "maybe"
        ? "uncertain"
        : "likely";
  const scoreValue = Number(parsed.score ?? parsed.confidence ?? (status === "likely" ? 84 : status === "uncertain" ? 50 : 8));
  const normalizedScore = scoreValue <= 1 ? scoreValue * 100 : scoreValue;
  const apiReasons = Array.isArray(parsed.reasons)
    ? parsed.reasons.map((reason) => String(reason)).filter(Boolean)
    : parsed.reason
      ? [String(parsed.reason)]
      : [];

  return {
    status,
    score: clampScore(normalizedScore),
    message:
      typeof parsed.message === "string" && parsed.message.trim()
        ? parsed.message.trim()
        : status === "likely"
          ? "OpenAI says this looks like a conversation."
          : status === "uncertain"
            ? "OpenAI is not fully sure this is a conversation. Confirm before generating a reply."
            : "This does not look like a conversation. Paste or screenshot messages to generate a reply.",
    reasons: (apiReasons.length ? apiReasons : [`OpenAI classified this text as ${status}.`]).slice(0, 4),
    canConfirm: status === "uncertain" || Boolean(parsed.canConfirm)
  };
}

async function validateConversationWithOpenAI(
  rawContext: string,
  localValidation: ConversationValidation
): Promise<{ validation: ConversationValidation; usedApi: boolean; error?: string }> {
  const trimmed = cleanConversationContext(rawContext).slice(0, 6000);

  if (!trimmed) {
    return { validation: localValidation, usedApi: false };
  }

  const prompt = [
    {
      role: "user",
      content: [
        "Classify whether this captured OCR/pasted text is a chat conversation or message thread suitable for generating a reply.",
        "Return JSON only with this exact shape: {\"status\":\"likely|uncertain|invalid\",\"score\":0-100,\"message\":\"...\",\"reasons\":[\"...\"],\"canConfirm\":true|false}.",
        "Important: DO NOT mark text invalid just because it is long, paragraph-like, multiline, has multiple sentences, has punctuation, includes emojis, includes links, or has usernames/timestamps nearby.",
        "Treat Discord, WhatsApp, Signal, Instagram, Messenger, Telegram, SMS, and similar OCR as messages when user-generated chat content is present.",
        "Mark invalid only when the text is clearly not messages, such as navigation/sidebar labels, settings pages, standalone timestamps/dates, buttons, status labels, notification banners, articles, legal text, menus, or random UI fragments with no user-generated message content.",
        "Use uncertain when the text might be messages but is too thin or mixed to be confident.",
        "For invalid, use this message: This does not look like a conversation. Paste or screenshot messages to generate a reply.",
        JSON.stringify(
          {
            localStatus: localValidation.status,
            localScore: localValidation.score,
            capturedText: trimmed
          },
          null,
          2
        )
      ].join("\n")
    }
  ];

  try {
    const response = await callOpenAIInput(prompt, 500, [DEFAULT_MODEL, "gpt-4.1-mini"]);
    return { validation: normalizeValidationFromApi(response, localValidation), usedApi: true };
  } catch (error) {
    return {
      validation: {
        ...localValidation,
        reasons: [`OpenAI validation was unavailable: ${userFacingOpenAIError(error)}`, ...localValidation.reasons].slice(0, 4)
      },
      usedApi: false,
      error: userFacingOpenAIError(error)
    };
  }
}

// OpenAI keys are "sk-" (optionally "sk-proj-") followed by a long token.
const API_KEY_PATTERN = /^sk-[A-Za-z0-9_-]{20,}$/;

type ApiKeyValidation = {
  valid: boolean;
  formatOk: boolean;
  reachedOpenAI: boolean;
  status: number;
  message: string;
};

// Verifies a key is well-formed and accepted by OpenAI. Uses GET /v1/models — a
// free auth check that spends no tokens. Never logs the key itself.
async function validateApiKey(apiKey: string): Promise<ApiKeyValidation> {
  const trimmed = apiKey.trim();

  if (!API_KEY_PATTERN.test(trimmed)) {
    return {
      valid: false,
      formatOk: false,
      reachedOpenAI: false,
      status: 0,
      message: 'That does not look like an OpenAI API key. Keys start with "sk-" followed by a long token.'
    };
  }

  try {
    const response = await fetch("https://api.openai.com/v1/models", {
      headers: { Authorization: `Bearer ${trimmed}` }
    });

    if (response.ok) {
      logger.info("[kibo-openai] key validation: accepted by OpenAI (200).");
      return { valid: true, formatOk: true, reachedOpenAI: true, status: 200, message: "API key verified with OpenAI." };
    }

    const error = await parseOpenAIError(response);
    logger.info(`[kibo-openai] key validation: rejected status=${response.status} type=${error.type ?? "?"}`);
    return { valid: false, formatOk: true, reachedOpenAI: true, status: response.status, message: userFacingOpenAIError(error) };
  } catch (error) {
    logger.info(`[kibo-openai] key validation: could not reach OpenAI (${(error as Error).message}).`);
    return {
      valid: false,
      formatOk: true,
      reachedOpenAI: false,
      status: 0,
      message: "Could not reach OpenAI to verify the key (offline?). It was saved unverified."
    };
  }
}

function fallbackReplies(payload: ReplyPayload) {
  const who = payload.person || "them";
  const outcome = payload.outcome || "keep things calm";
  const tone = payload.tone.toLowerCase();
  const latest = latestReplyTarget(payload.context || payload.message);
  const aboutBadminton = /\bbadminton\b/i.test(latest);
  const isInvite = /\b(coming|come|go|free|meet|plans|today|tomorrow|wednesday|saturday)\b/i.test(latest);

  if (tone.includes("flirty")) {
    return [
      aboutBadminton
        ? "Yeah I can go. I should be healed enough by then, so count me in."
        : `I am here now, ${who}. Slightly late, but with a better answer.`,
      isInvite ? "I am down. Just send me the plan and I will try to be a normal amount of excited." : "I was not ignoring you, I just needed a second before saying something ridiculous.",
      "Not ignoring you. I was trying to avoid sending the first chaotic thing my brain suggested."
    ];
  }

  if (tone.includes("boundary")) {
    return [
      isInvite ? "I cannot commit yet, but I will let you know when I am sure." : "I want to talk about this, but I need the conversation to stay respectful.",
      isInvite ? "I might sit this one out if I am still not feeling right." : "I can respond when this feels like a conversation, not pressure.",
      `I hear you. I still want to ${outcome}, but I am not comfortable with this tone.`
    ];
  }

  if (tone.includes("apology")) {
    return [
      "You are right to bring this up. I could have handled it better, and I am sorry.",
      "I get why that upset you. I should have communicated better, and I want to fix it.",
      "That is fair. I did not manage this well, and I understand why you are frustrated."
    ];
  }

  if (tone.includes("professional")) {
    return [
      isInvite ? "Thanks for checking. I should be able to make it, but I will confirm properly before then." : "Thanks for flagging this. I am reviewing the details now and will send a clear update shortly.",
      isInvite ? "That should work for me. Please send over the details when you have them." : "I understand the concern. I will check the context and follow up with a concrete next step.",
      isInvite ? "I can likely attend. I will confirm once I know I am fully recovered." : "Appreciate the follow-up. I am looking into it and will confirm timing as soon as I can."
    ];
  }

  return [
    aboutBadminton ? "Yea I can go, I should be healed by then." : "I hear you. I needed a moment to think, and I can talk about it now.",
    isInvite ? "Yeah, I should be good for it. Send me the details." : "I am not ignoring this. I just wanted to respond carefully instead of reacting badly.",
    isInvite ? `I am up for it. I would like to ${outcome || "make it work"}.` : `That makes sense to ask. I would like to ${outcome}, and I can explain my side too.`
  ];
}

function latestReplyTarget(rawContext: string) {
  const transcript = parseChatTranscript(rawContext);
  const meaningful = transcript.messages
    .filter((message) => !/visible draft/i.test(message.sender) && message.text.trim())
    .at(-1);

  return meaningful?.text || cleanConversationContext(rawContext).split(/\n/).filter(Boolean).at(-1) || "";
}

function estimateContextTokens(text: string) {
  return Math.max(0, Math.ceil(text.trim().length / 4));
}

function cleanConversationContext(text: string) {
  return text
    .replace(/[\u200e\u200f\u202a-\u202e]/g, "")
    .replace(/\r/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{4,}/g, "\n\n\n")
    .trim();
}

function isUserSender(sender: string): boolean {
  return /^(me|myself|you|i|visible draft)$/i.test(sender.trim());
}

function applyMessageDirections(messages: ParsedChatMessage[]): ParsedChatMessage[] {
  const hasUserMarker = messages.some((message) => isUserSender(message.sender));

  return messages.map((message) => ({
    ...message,
    direction: isUserSender(message.sender) ? "outgoing" : hasUserMarker ? "incoming" : "unknown"
  }));
}

function parseChatLineRobust(line: string): ParsedChatMessage | null {
  const trimmed = line.trim();

  if (!trimmed || isSystemLine(trimmed) || /^(https?:\/\/|www\.)/i.test(trimmed)) {
    return null;
  }

  const patterns: Array<{ name: string; regex: RegExp }> = [
    {
      name: "timestamped export",
      regex:
        /^\[?(\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4},?\s+\d{1,2}:\d{2}(?::\d{2})?\s?(?:AM|PM)?)\]?\s*[-\u2013\u2014]\s*([^:]{1,80}):\s*(.+)$/i
    },
    {
      name: "bracket timestamp name",
      regex:
        /^\[(\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4},?\s+\d{1,2}:\d{2}(?::\d{2})?\s?(?:AM|PM)?)\]\s*([^:]{1,80}):\s*(.+)$/i
    },
    {
      name: "named timestamp",
      regex:
        /^([^:]{1,80})\s+(?:at\s+)?(\d{1,2}:\d{2}\s?(?:AM|PM)?|\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4}.*?)\s*[-\u2013\u2014]\s*(.+)$/i
    },
    {
      name: "timestamp name",
      regex:
        /^(\d{1,2}:\d{2}\s?(?:AM|PM)?|\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4}.*?)\s+([^:]{1,80}):\s*(.+)$/i
    },
    {
      name: "name colon",
      regex: /^([^:\n]{1,80}):\s+(.+)$/
    },
    {
      name: "name dash",
      regex: /^([A-Za-z][\w .@+\-'\u2019]{0,79})\s+[-\u2013\u2014]\s+(.+)$/
    }
  ];

  for (const pattern of patterns) {
    const match = trimmed.match(pattern.regex);

    if (!match) {
      continue;
    }

    if (pattern.name === "timestamped export" || pattern.name === "bracket timestamp name") {
      return { timestamp: match[1].trim(), sender: sanitizeSender(match[2]), text: match[3].trim() };
    }

    if (pattern.name === "named timestamp") {
      return { sender: sanitizeSender(match[1]), timestamp: match[2].trim(), text: match[3].trim() };
    }

    if (pattern.name === "timestamp name") {
      return { timestamp: match[1].trim(), sender: sanitizeSender(match[2]), text: match[3].trim() };
    }

    const sender = sanitizeSender(match[1]);

    if (!looksLikeSender(sender)) {
      continue;
    }

    return { sender, text: match[2].trim() };
  }

  return null;
}

function looksLikeTimestamp(line: string) {
  return /^(\d{1,2}:\d{2}\s?(?:AM|PM)?|\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4}|today|yesterday|mon|tue|wed|thu|fri|sat|sun|monday|tuesday|wednesday|thursday|friday|saturday|sunday)/i.test(
    line.trim()
  );
}

function isSystemLine(line: string) {
  return /^(messages and calls are end-to-end encrypted|missed voice call|missed video call|you deleted this message|this message was deleted|image omitted|video omitted|audio omitted|sticker omitted|gif omitted|created group|changed the subject|added |left$|joined using)/i.test(
    line.trim()
  );
}

function looksLikeSender(sender: string) {
  return (
    sender.length > 0 &&
    sender.length <= 80 &&
    !/^\d+$/.test(sender) &&
    !looksLikeTimestamp(sender) &&
    !/^(http|https|www|sent|delivered|read|edited|settings|account|privacy|notifications|terms|subscribe|menu|home|search)$/i.test(sender)
  );
}

function sanitizeSender(sender: string) {
  return sender
    .replace(/^\[|\]$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

function wordCount(text: string) {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function clampScore(score: number) {
  return Math.max(0, Math.min(100, Math.round(score)));
}

const VALID_SHORT_MESSAGE_PATTERN =
  /^(ok|okay|k|yeah|yea|yep|yes|nah|nope|no|lol|lmao|haha+|fr|real|same|sure|bet|cool|fine|maybe|thanks|ty|why|when|where|who|what|how)$/i;
const CHAT_WORD_PATTERN =
  /\b(i|i'm|im|i’ll|ill|i’d|id|me|my|you|u|ur|your|we|us|bro|mate|hey|hi|hello|yeah|yea|yep|nah|nope|ok|okay|lol|lmao|haha+|tbh|ngl|idk|rn|wanna|gonna|gotta|dont|don't|didnt|didn’t|cant|can't|literally|sorry|thanks|please|pls|why|what|when|where|how)\b|\?/i;
const UI_ONLY_PATTERN =
  /^(search|add friend|friends|message requests|message #?[a-z0-9_-]+|online|offline|idle|typing(?:\.{3}|…)?|last seen(?: .*)?|reply|forward|copy|copy text|delete|delete message|edit|pin|pin message|mark unread|mute|unmute|block|report|share|save|cancel|back|next|home|profile|settings|account|privacy|notifications|terms|menu|channels|direct messages|voice channels|text channels|server|servers|jump to present|new messages|download|open original|add reaction)$/i;
const NOTIFICATION_PATTERN =
  /\b(new messages|message requests|joined the (?:server|group|channel)|left the (?:server|group|channel)|missed (?:voice|video)? ?call|changed the subject|pinned a message|reacted with|end-to-end encrypted|messages and calls are end-to-end encrypted)\b/i;
const STANDALONE_DATE_PATTERN =
  /^(today|yesterday|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun|\d{1,2}[\/.-]\d{1,2}(?:[\/.-]\d{2,4})?|\d{1,2}\s+[a-z]{3,9}\s+\d{2,4})$/i;
const STANDALONE_TIME_PATTERN = /^\d{1,2}:\d{2}(?::\d{2})?\s?(?:AM|PM)?$/i;

function normalizeOcrLine(line: string) {
  return line.replace(/\s+/g, " ").trim();
}

function hasEmoji(text: string) {
  return /\p{Extended_Pictographic}/u.test(text);
}

function hasUrl(text: string) {
  return /\bhttps?:\/\/|\bwww\./i.test(text);
}

function looksLikeStandaloneUsername(line: string) {
  const trimmed = normalizeOcrLine(line);

  if (!trimmed || VALID_SHORT_MESSAGE_PATTERN.test(trimmed) || CHAT_WORD_PATTERN.test(trimmed)) {
    return false;
  }

  return (
    trimmed.length >= 3 &&
    trimmed.length <= 36 &&
    /^[A-Za-z0-9_.@+\-\u2019']+$/.test(trimmed) &&
    (/[A-Z].*[A-Z]/.test(trimmed) || /\d/.test(trimmed) || /[_.@+\-]/.test(trimmed))
  );
}

function isObviousUiOnlyLine(line: string) {
  const trimmed = normalizeOcrLine(line);

  if (!trimmed) return true;
  if (VALID_SHORT_MESSAGE_PATTERN.test(trimmed)) return false;
  if (STANDALONE_TIME_PATTERN.test(trimmed) || STANDALONE_DATE_PATTERN.test(trimmed)) return true;
  if (UI_ONLY_PATTERN.test(trimmed) || NOTIFICATION_PATTERN.test(trimmed)) return true;
  if (/^#\s?[a-z0-9][\w-]{1,40}$/i.test(trimmed)) return true;
  if (/^(discord|whatsapp|telegram|signal|instagram|messenger)$/i.test(trimmed)) return true;
  if (looksLikeStandaloneUsername(trimmed)) return true;

  return false;
}

function scoreMessageLikeLine(line: string) {
  const trimmed = normalizeOcrLine(line);

  if (!trimmed) return { score: -12, uiOnly: true };
  if (isObviousUiOnlyLine(trimmed)) return { score: -12, uiOnly: true };

  let score = 0;
  const words = wordCount(trimmed);

  if (VALID_SHORT_MESSAGE_PATTERN.test(trimmed)) score += 64;
  if (CHAT_WORD_PATTERN.test(trimmed)) score += 14;
  if (/\b(tbh|ngl|lol|lmao|haha+|bro|rn|wanna|gonna|gotta|idk|dont|don't|didnt|didn’t|cant|can't)\b/i.test(trimmed)) {
    score += 12;
  }
  if (/\b(i|me|my|you|u|ur|your|we|us)\b/i.test(trimmed)) score += 10;
  if (/[?!]/.test(trimmed)) score += 6;
  if (/[.,;:]/.test(trimmed)) score += 3;
  if (hasEmoji(trimmed)) score += 8;
  if (hasUrl(trimmed)) score += 6;
  if (/\d{1,2}:\d{2}/.test(trimmed) && words >= 4) score += 8;
  if (/\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4}/.test(trimmed) && words >= 4) score += 8;
  if (/^[A-Za-z0-9_.@+\-\u2019']{2,36}\s+\d{1,2}[\/.-]\d{1,2}/.test(trimmed)) score += 8;
  if (words >= 4) score += 8;
  if (words >= 12) score += 14;
  if (words >= 28) score += 18;
  if ((trimmed.match(/[.!?]/g) || []).length >= 2) score += 8;

  return { score, uiOnly: false };
}

function analyzeOcrMessageSignals(text: string) {
  const lines = text
    .split("\n")
    .map(normalizeOcrLine)
    .filter(Boolean);
  const scored = lines.map((line) => ({ line, ...scoreMessageLikeLine(line) }));
  const keptLines = scored.filter((entry) => !entry.uiOnly).map((entry) => entry.line);
  const uiOnlyCount = scored.length - keptLines.length;
  const messageLikeCount = scored.filter((entry) => entry.score >= 12).length;
  const positiveScore = scored.reduce((sum, entry) => sum + Math.max(0, entry.score), 0);
  const negativeScore = uiOnlyCount * 10;
  const keptText = keptLines.join("\n").trim();
  const keptWords = wordCount(keptText);
  const hasConversationalText = CHAT_WORD_PATTERN.test(keptText);
  const hasOnlyValidShortMessage = keptLines.length === 1 && VALID_SHORT_MESSAGE_PATTERN.test(keptLines[0]);

  let blockScore = Math.min(58, positiveScore) - negativeScore;
  const reasons: string[] = [];

  if (messageLikeCount > 0) {
    reasons.push(`Found ${messageLikeCount} message-like OCR line${messageLikeCount === 1 ? "" : "s"}.`);
  }

  if (uiOnlyCount > 0) {
    reasons.push(`Ignored ${uiOnlyCount} UI-only OCR line${uiOnlyCount === 1 ? "" : "s"}.`);
  }

  if (hasOnlyValidShortMessage) {
    blockScore += 18;
    reasons.push("The OCR block is a valid short chat reply.");
  } else if (keptWords >= 8 && hasConversationalText) {
    blockScore += 22;
    reasons.push("Paragraph-shaped text still reads like user-written chat.");
  } else if (keptWords >= 8) {
    blockScore += 10;
    reasons.push("Long message text was retained instead of treated as UI.");
  }

  if (keptLines.length >= 2 && messageLikeCount >= 1) {
    blockScore += 8;
    reasons.push("Line breaks look like message wrapping or a short exchange.");
  }

  return {
    score: blockScore,
    keptText,
    keptLines,
    uiOnlyCount,
    totalLines: lines.length,
    messageLikeCount,
    hasOnlyValidShortMessage,
    reasons
  };
}

function evaluateConversationValidation(
  rawContext: string,
  transcript: Pick<ParsedChatTranscript, "messages" | "participants" | "format">,
  ocrSignals = analyzeOcrMessageSignals(cleanConversationContext(rawContext))
): ConversationValidation {
  const cleaned = cleanConversationContext(rawContext);

  if (!cleaned) {
    return {
      status: "invalid",
      score: 0,
      message: "Paste or capture messages to generate a reply.",
      reasons: ["No captured text was found."],
      canConfirm: false
    };
  }

  const lines = cleaned
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const messageTexts = transcript.messages.length ? transcript.messages.map((message) => message.text) : lines;
  const participantSwitches = transcript.messages.reduce((count, message, index, messages) => {
    if (index === 0) return count;
    return messages[index - 1].sender !== message.sender ? count + 1 : count;
  }, 0);
  const timestampCount =
    transcript.messages.filter((message) => message.timestamp).length +
    lines.filter((line) => looksLikeTimestamp(line)).length;
  const directConversationPattern =
    /\b(i|i'm|im|me|my|you|your|we|us|hey|hi|hello|yeah|yep|nope|ok|okay|sorry|thanks|please|can|could|would|why|what|when|where|how)\b|\?/i;
  const directConversationHits = Math.max(
    messageTexts.filter((text) => directConversationPattern.test(text)).length,
    lines.filter((line) => directConversationPattern.test(line)).length
  );
  const shortMessageLines = messageTexts.filter((text) => text.length <= 180 && wordCount(text) <= 36).length;
  const menuLikeLines = lines.filter((line) =>
    /^(settings|account|privacy|notifications|home|search|profile|menu|terms|log in|sign up|subscribe|share|comment|like|file|edit|view|help|cancel|save|next|back)$/i.test(
      line
    )
  ).length;
  const nonChatHits = [
    /\b(privacy policy|terms of service|cookie policy|copyright|all rights reserved|subscribe to|newsletter|advertisement)\b/i,
    /\b(table of contents|abstract|references|bibliography|chapter|article by|published on)\b/i,
    /\b(settings|account settings|notifications|preferences|security and privacy)\b/i,
    /\b(function|const|let|class|import|export|return|console\.log)\b/,
    /[{;}]{3,}/
  ].filter((pattern) => pattern.test(cleaned)).length;
  const urlCount = (cleaned.match(/\bhttps?:\/\/|\bwww\./gi) || []).length;

  let score = ocrSignals.score;
  const reasons: string[] = [...ocrSignals.reasons];

  if (transcript.messages.length >= 3) {
    score += 38;
    reasons.push(`Detected ${transcript.messages.length} message-like lines.`);
  } else if (transcript.messages.length === 2) {
    score += 28;
    reasons.push("Detected a short two-message exchange.");
  } else if (transcript.messages.length === 1) {
    score += 10;
    reasons.push("Detected one structured message.");
  }

  if (transcript.participants.length >= 2) {
    score += 22;
    reasons.push(`Found ${transcript.participants.length} speakers.`);
  } else if (transcript.participants.length === 1 && transcript.messages.length >= 3) {
    score += 8;
    reasons.push("Found repeated messages from one speaker.");
  }

  if (participantSwitches >= 2) {
    score += 12;
    reasons.push("Messages alternate between speakers.");
  } else if (participantSwitches === 1) {
    score += 6;
  }

  if (timestampCount >= 2) {
    score += 12;
    reasons.push("Chat-style timestamps are present.");
  } else if (timestampCount === 1) {
    score += 6;
  }

  if (shortMessageLines >= 3) {
    score += 14;
    reasons.push("Most lines are short like chat messages.");
  } else if (shortMessageLines >= 2) {
    score += 8;
  }

  if (directConversationHits >= 2) {
    score += 14;
    reasons.push("The text includes conversational phrasing.");
  } else if (directConversationHits === 1) {
    score += 6;
  }

  if (transcript.messages.length <= 1 && lines.length >= 2 && directConversationHits >= 2) {
    score += 12;
    reasons.push("Unlabelled lines still read like a possible exchange.");
  }

  if (transcript.messages.some((message) => message.direction && message.direction !== "unknown")) {
    score += 6;
    reasons.push("A user/contact direction could be inferred.");
  }

  if (transcript.format !== "plain text") {
    score += 6;
  }

  if (nonChatHits) {
    score -= Math.min(50, nonChatHits * 20);
    reasons.push("Found patterns that look like app chrome, articles, settings, code, or policy text.");
  }

  if (menuLikeLines >= 3) {
    score -= 32;
    reasons.push("Many lines look like navigation or settings labels.");
  }

  if (urlCount > 1) {
    score += 6;
    reasons.push("Links are allowed inside message text.");
  }

  const finalScore = clampScore(score);
  let status: ConversationValidationStatus = finalScore >= 62 ? "likely" : finalScore >= 36 ? "uncertain" : "invalid";

  if (ocrSignals.hasOnlyValidShortMessage) {
    status = "likely";
  }
  if (transcript.messages.length >= 3 && transcript.participants.length >= 2 && nonChatHits === 0) {
    status = "likely";
  }
  if (nonChatHits >= 2 || menuLikeLines >= 4 || (ocrSignals.totalLines > 0 && !ocrSignals.keptLines.length)) {
    status = "invalid";
  }

  const message =
    status === "likely"
      ? "This looks like a conversation."
      : status === "uncertain"
        ? "This might be a conversation. Confirm before generating a reply."
        : "This does not look like a conversation. Paste or screenshot messages to generate a reply.";

  return {
    status,
    score: finalScore,
    message,
    reasons: reasons.slice(0, 4),
    canConfirm: status === "uncertain"
  };
}

function buildParsedTranscript(rawContext: string, messages: ParsedChatMessage[], format: string): ParsedChatTranscript {
  const directedMessages = applyMessageDirections(messages).slice(-MAX_PARSED_MESSAGES);
  const participants = Array.from(new Set(directedMessages.map((message) => message.sender))).slice(0, 12);
  const validation = evaluateConversationValidation(rawContext, {
    messages: directedMessages,
    participants,
    format
  });

  return {
    messages: directedMessages,
    participants,
    format,
    confidence: validation.score / 100,
    status: validation.status
  };
}

function parseChatTranscript(rawContext: string): ParsedChatTranscript {
  const cleaned = cleanConversationContext(rawContext);
  const normalized = parseNormalizedTranscript(cleaned);

  if (normalized) {
    return normalized;
  }

  const messages: ParsedChatMessage[] = [];
  let detectedFormat = "plain text";
  const lines = cleaned
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];

    if (isSystemLine(line)) {
      continue;
    }

    const parsed = parseChatLineRobust(line);

    if (parsed?.sender && parsed.text) {
      messages.push(parsed);
      if (parsed.timestamp) {
        detectedFormat = "timestamped chat export";
      } else if (detectedFormat === "plain text") {
        detectedFormat = "speaker-labelled chat";
      }
      continue;
    }

    const nextLine = lines[index + 1] || "";
    const followingLine = lines[index + 2] || "";
    const senderTimestamp = parseSenderTimestampLine(line);
    if (senderTimestamp && nextLine && !parseChatLineRobust(nextLine)) {
      const collected = collectMessageBlock(lines, index + 1);
      messages.push({ ...senderTimestamp, text: collected.text });
      detectedFormat = "block chat copy";
      index = collected.nextIndex - 1;
      continue;
    }

    if (looksLikeSender(line) && looksLikeTimestamp(nextLine) && followingLine && !parseChatLineRobust(followingLine)) {
      const collected = collectMessageBlock(lines, index + 2);
      messages.push({ sender: sanitizeSender(line), timestamp: nextLine, text: collected.text });
      detectedFormat = "block chat copy";
      index = collected.nextIndex - 1;
      continue;
    }

    if (looksLikeSender(line) && nextLine && !looksLikeTimestamp(nextLine) && !parseChatLineRobust(nextLine)) {
      const nextNext = lines[index + 2] || "";
      if (!nextNext || looksLikeSender(nextNext) || parseChatLineRobust(nextNext)) {
        messages.push({ sender: sanitizeSender(line), text: nextLine });
        detectedFormat = "block chat copy";
        index += 1;
        continue;
      }
    }

    if (/^(me|you)$/i.test(line) && nextLine && !parseChatLineRobust(nextLine)) {
      messages.push({ sender: sanitizeSender(line), text: nextLine });
      detectedFormat = "block chat copy";
      index += 1;
      continue;
    }

    const previous = messages[messages.length - 1];
    if (previous) {
      previous.text = `${previous.text}\n${line}`.trim();
    }
  }

  return buildParsedTranscript(cleaned, messages, detectedFormat);
}

function parseNormalizedTranscript(text: string): ParsedChatTranscript | null {
  if (!/^\[Parsed chat transcript:\s*\d+\s+messages,/i.test(text.trim())) {
    return null;
  }

  const messages: ParsedChatMessage[] = [];
  let format = "normalized transcript";
  const firstLine = text.split(/\n/)[0] || "";
  const formatMatch = firstLine.match(/messages,\s*([^\]]+)\]/i);

  if (formatMatch?.[1]) {
    format = formatMatch[1].trim();
  }

  for (const line of text.split(/\n/)) {
    const trimmed = line.trim();

    if (!trimmed || /^\[(?:Parsed chat transcript|Participants):/i.test(trimmed)) {
      continue;
    }

    const match = trimmed.match(/^([^:(\n]{1,80})(?:\s+\(([^)]{1,80})\))?:\s*(.+)$/);

    if (!match) {
      const previous = messages[messages.length - 1];
      if (previous) {
        previous.text = `${previous.text}\n${trimmed}`.trim();
      }
      continue;
    }

    const sender = sanitizeSender(match[1]);
    const textPart = match[3].trim();

    if (!looksLikeSender(sender) || !textPart) {
      continue;
    }

    messages.push({
      sender,
      timestamp: match[2]?.trim(),
      text: textPart
    });
  }

  if (!messages.length) {
    return null;
  }

  return buildParsedTranscript(text, messages, format);
}

function parseSenderTimestampLine(line: string): { sender: string; timestamp: string } | null {
  const match = line
    .trim()
    .match(/^(.{1,80}?)\s{1,4}(today at \d{1,2}:\d{2}\s?(?:AM|PM)?|yesterday at \d{1,2}:\d{2}\s?(?:AM|PM)?|\d{1,2}:\d{2}\s?(?:AM|PM)?|\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4}.*?)$/i);

  if (!match) {
    return null;
  }

  const sender = sanitizeSender(match[1]);
  const timestamp = match[2].trim();

  if (!looksLikeSender(sender) || !looksLikeTimestamp(timestamp)) {
    return null;
  }

  return { sender, timestamp };
}

function collectMessageBlock(lines: string[], startIndex: number) {
  const parts: string[] = [];
  let index = startIndex;

  while (index < lines.length) {
    const line = lines[index];

    if (isSystemLine(line)) {
      index += 1;
      continue;
    }

    if (parts.length > 0) {
      const nextLine = lines[index + 1] || "";
      if (parseChatLineRobust(line) || parseSenderTimestampLine(line) || (looksLikeSender(line) && looksLikeTimestamp(nextLine))) {
        break;
      }
    }

    parts.push(line);
    index += 1;
  }

  return { text: parts.join("\n").trim(), nextIndex: index };
}

function formatParsedChat(transcript: ParsedChatTranscript) {
  if (transcript.messages.length < 2) {
    return "";
  }

  const header = [
    `[Parsed chat transcript: ${transcript.messages.length} messages, ${transcript.format}.]`,
    transcript.participants.length ? `[Participants: ${transcript.participants.join(", ")}]` : ""
  ].filter(Boolean);
  const body = transcript.messages.map((message) => {
    const timestamp = message.timestamp ? ` (${message.timestamp})` : "";
    return `${message.sender}${timestamp}: ${message.text}`;
  });

  return [...header, ...body].join("\n");
}

function compactOlderContext(text: string) {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const important = lines.filter((line) =>
    /[?!]|\b(sorry|late|why|when|where|explain|talk|upset|mad|angry|ignore|ignored|deadline|shift|boss|work|date|love|miss|said|mean|promise|cancel|plans|relationship)\b/i.test(
      line
    )
  );
  const source = important.length >= 6 ? important : lines;

  return source.slice(-36).join("\n").slice(-OLDER_CONTEXT_CHARS);
}

function budgetConversationContext(rawContext: string) {
  const cleaned = cleanConversationContext(rawContext);
  const ocrSignals = analyzeOcrMessageSignals(cleaned);
  const transcript = parseChatTranscript(cleaned);
  const validation = evaluateConversationValidation(cleaned, transcript, ocrSignals);
  const parsedChat = formatParsedChat(transcript);
  const filteredContext = ocrSignals.keptText || (validation.status === "invalid" ? "" : cleaned);
  const sourceText = parsedChat || filteredContext;

  if (!sourceText) {
    const emptyValidation = evaluateConversationValidation("", {
      messages: [],
      participants: [],
      format: "empty"
    });

    return {
      text: "",
      originalCharacters: 0,
      estimatedTokens: 0,
      truncated: false,
      parsed: false,
      messageCount: 0,
      participants: [],
      latestMessage: "",
      confidence: 0,
      validation: emptyValidation,
      format: "empty",
      strategy: "No extra copied context found."
    };
  }

  if (sourceText.length <= MAX_COMPLETE_CONTEXT_CHARS) {
    return {
      text: sourceText,
      originalCharacters: cleaned.length,
      estimatedTokens: estimateContextTokens(sourceText),
      truncated: false,
      parsed: Boolean(parsedChat),
      messageCount: transcript.messages.length,
      participants: transcript.participants,
      latestMessage: transcript.messages.at(-1)
        ? `${transcript.messages.at(-1)?.sender}: ${transcript.messages.at(-1)?.text}`
        : "",
      confidence: validation.score / 100,
      validation,
      format: transcript.format,
      strategy: parsedChat
        ? `Detected ${transcript.messages.length} chat messages and used the complete normalized transcript.`
        : "Using complete copied/pasted context."
    };
  }

  const recent = sourceText.slice(-RECENT_CONTEXT_CHARS);
  const older = sourceText.slice(0, Math.max(0, sourceText.length - RECENT_CONTEXT_CHARS));
  const compactedOlder = compactOlderContext(older);
  const budgeted = [
    "[Older conversation context condensed to save tokens. Recent messages below are verbatim.]",
    compactedOlder,
    "",
    "[Most recent messages, kept verbatim.]",
    recent
  ]
    .filter(Boolean)
    .join("\n");

  return {
    text: budgeted,
    originalCharacters: cleaned.length,
    estimatedTokens: estimateContextTokens(budgeted),
    truncated: true,
    parsed: Boolean(parsedChat),
    messageCount: transcript.messages.length,
    participants: transcript.participants,
    latestMessage: transcript.messages.at(-1)
      ? `${transcript.messages.at(-1)?.sender}: ${transcript.messages.at(-1)?.text}`
      : "",
    confidence: validation.score / 100,
    validation,
    format: transcript.format,
    strategy: parsedChat
      ? `Detected ${transcript.messages.length} chat messages from ${transcript.format}; context was ${cleaned.length.toLocaleString()} characters, so Kibo kept recent messages verbatim and condensed older lines.`
      : `Context was ${cleaned.length.toLocaleString()} characters, so Kibo kept recent messages verbatim and condensed older lines.`
  };
}

function inspectConversationContext(rawContext: string): ContextInspectionResult {
  const budgeted = budgetConversationContext(rawContext);

  return {
    normalizedContext: budgeted.text,
    strategy: budgeted.strategy,
    parsed: Boolean(budgeted.parsed),
    format: budgeted.format || "plain text",
    messageCount: budgeted.messageCount || 0,
    participants: budgeted.participants || [],
    latestMessage: budgeted.latestMessage || "",
    estimatedTokens: budgeted.estimatedTokens,
    confidence: budgeted.confidence || 0,
    validation: budgeted.validation
  };
}

// ── Explicit "learn a texting style" import ──────────────────────────────────
//
// The user pastes a real conversation with one person. We reuse the same chat
// conversation ingestion layer that budgets reply context to turn the paste into
// structured messages, infer which side is the user, and hand them to the
// learning store for local analysis. Nothing is read automatically and nothing
// leaves the device — profiles are encrypted at rest (see learningStore).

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

function analyzeConversationExamples(input: LearnFromExamplesInput): LearnFromExamplesResult {
  const person = input.person.trim();
  if (!person) {
    return { ok: false, error: "Add who this conversation is with so Kibo can label the style." };
  }

  const raw = (input.text || "").trim();
  if (!raw) {
    return { ok: false, error: "Paste some messages first — Kibo only learns from what you add here." };
  }

  const transcript = parseChatTranscript(raw);
  if (transcript.messages.length < 2 || transcript.status === "invalid") {
    return {
      ok: false,
      error:
        "Couldn't read a back-and-forth from that paste. Put each message on its own line, ideally labelled (e.g. \"Alex: hey\" and \"Me: hi\")."
    };
  }

  const messages: IngestedMessage[] = transcript.messages.map((message) => ({
    text: message.text,
    isFromUser: isUserSender(message.sender),
    timestamp: message.timestamp
  }));

  const ingestInput: IngestConversationInput = {
    person,
    relationship: input.relationship?.trim() || undefined,
    messages
  };

  const profile = learningStore.ingestConversation(ingestInput);
  const yourMessages = messages.filter((message) => message.isFromUser).length;

  return {
    ok: true,
    profile,
    summary: {
      totalMessages: messages.length,
      yourMessages,
      theirMessages: messages.length - yourMessages,
      format: transcript.format
    }
  };
}


// ── Inline reply refinement ──────────────────────────────────────────────────
// Takes one already-generated reply and rewrites it per a quick instruction
// (shorter, warmer, etc.). Reuses the same OpenAI path and returns only the
// rewritten text, so the renderer can swap a single card in place.

type RefineInstruction = "shorter" | "longer" | "warmer" | "direct" | "grammar";

type RefineReplyInput = {
  reply: string;
  instruction: RefineInstruction;
  person?: string;
  relationship?: string;
  tone?: string;
  context?: string;
};

const REFINE_GUIDANCE: Record<RefineInstruction, string> = {
  shorter: "Make it noticeably shorter and punchier without losing the core point.",
  longer: "Add a little more warmth and detail, but keep it sendable and natural (still under ~60 words).",
  warmer: "Make it warmer and friendlier without becoming fake or over-sweet.",
  direct: "Make it more direct and confident. Trim hedging like 'maybe', 'I think', and 'just'.",
  grammar: "Fix spelling, grammar, and punctuation only. Keep the wording, voice, and length essentially the same."
};

async function refineReply(input: RefineReplyInput): Promise<{ ok: boolean; reply?: string; error?: string }> {
  const base = (input.reply || "").trim();
  if (!base) {
    return { ok: false, error: "Nothing to refine yet." };
  }

  const guidance = REFINE_GUIDANCE[input.instruction] || REFINE_GUIDANCE.grammar;
  const prompt = [
    {
      role: "user",
      content: [
        "Rewrite this single chat reply per the instruction.",
        "Keep it first-person, sendable as-is, and in the same language as the original.",
        "Return JSON only in this shape: {\"reply\":\"...\"}.",
        guidance,
        JSON.stringify(
          {
            instruction: input.instruction,
            currentReply: base,
            person: input.person || "unknown",
            relationship: input.relationship || "unknown",
            tone: input.tone || "unspecified",
            conversationContext: (input.context || "").slice(-2000) || "not provided"
          },
          null,
          2
        )
      ].join("\n")
    }
  ];

  try {
    const text = await callOpenAIInput(prompt, 800, [DEFAULT_MODEL, "gpt-4.1-mini"]);
    const parsed = parseJsonObject(text);
    const refined = parsed && typeof parsed.reply === "string" ? parsed.reply.trim() : text.trim();
    if (!refined) {
      return { ok: false, error: "OpenAI returned an empty rewrite." };
    }
    return { ok: true, reply: refined };
  } catch (error) {
    return { ok: false, error: userFacingOpenAIError(error) };
  }
}

// ── Auto-detect relationship / tone / outcome from captured context ───────────
// Best-effort pre-fill so the user does not have to pick. On any failure we return
// an empty object and the UI simply leaves the fields blank.

const SUGGESTABLE_TONES = ["Calm", "Flirty", "Professional", "Savage but safe", "Apology", "Boundary"];

type SuggestedContext = { relationship?: string; tone?: string; outcome?: string; summary?: string };

async function suggestReplyContext(context: string): Promise<SuggestedContext> {
  const trimmed = cleanConversationContext(context || "").slice(0, 4000);
  if (!trimmed) {
    return {};
  }

  const prompt = [
    {
      role: "user",
      content: [
        "From this captured chat, infer how the user should reply.",
        `Choose tone from exactly this list: ${SUGGESTABLE_TONES.join(", ")}.`,
        "relationship is a short guess like 'friend', 'manager', 'partner', or 'date'. Leave it empty if unclear.",
        "outcome is a short phrase like 'de-escalate', 'say no politely', or 'confirm plans'.",
        "Return JSON only: {\"relationship\":\"...\",\"tone\":\"...\",\"outcome\":\"...\",\"summary\":\"...\"}.",
        JSON.stringify({ capturedText: trimmed }, null, 2)
      ].join("\n")
    }
  ];

  try {
    const text = await callOpenAIInput(prompt, 400, [DEFAULT_MODEL, "gpt-4.1-mini"]);
    const parsed = parseJsonObject(text);
    if (!parsed) {
      return {};
    }

    const toneRaw = typeof parsed.tone === "string" ? parsed.tone.trim() : "";
    const tone = SUGGESTABLE_TONES.find((option) => option.toLowerCase() === toneRaw.toLowerCase());

    return {
      relationship: typeof parsed.relationship === "string" ? parsed.relationship.trim().slice(0, 60) : undefined,
      tone,
      outcome: typeof parsed.outcome === "string" ? parsed.outcome.trim().slice(0, 80) : undefined,
      summary: typeof parsed.summary === "string" ? parsed.summary.trim().slice(0, 200) : undefined
    };
  } catch {
    return {};
  }
}

// -- Capture Text (snip) pipeline ------------------------------------------------
//
// The reliable, button-triggered path: hide Kibo → capture the display at full
// resolution → show a frozen, dimmed overlay → user drags a box around the
// messages → crop the capture to that box → OCR it locally (Windows.Media.Ocr)
// → lightly tidy whitespace → hand the raw text to the renderer's editable box.
//
// Deliberately does NO sidebar-stripping or transcript "guessing": the user
// selects exactly what to read, so there is nothing to guess. Every stage emits
// a safe [kibo-read] log; raw text only under KIBO_DEBUG_RAW_TEXT.

type SnipRect = { xRatio: number; yRatio: number; wRatio: number; hRatio: number };

// Self-contained overlay UI, loaded as a data URL so there is no extra HTML file
// to package. Shows the frozen screenshot dimmed and lets the user drag a box.
function snipOverlayHtml() {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;padding:0;overflow:hidden;width:100vw;height:100vh;background:#000;cursor:crosshair;user-select:none}
    #shot{position:fixed;inset:0;width:100vw;height:100vh;object-fit:fill;filter:brightness(0.45)}
    #hint{position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:10;pointer-events:none;
      font:600 14px system-ui,Segoe UI,sans-serif;color:#fff;background:rgba(20,20,28,.82);
      padding:9px 16px;border-radius:999px;box-shadow:0 4px 16px rgba(0,0,0,.5)}
    #sel{position:fixed;display:none;z-index:5;border:2px solid #818cf8;background:rgba(129,140,248,.16);
      box-shadow:0 0 0 9999px rgba(0,0,0,.0)}
  </style></head><body>
    <img id="shot" alt=""><div id="hint">Drag a box around the messages · Esc to cancel</div><div id="sel"></div>
    <script>
      const img=document.getElementById('shot'),sel=document.getElementById('sel'),hint=document.getElementById('hint');
      window.snip.onImage(function(d){img.src=d;});
      var sx=0,sy=0,drawing=false;
      function draw(ax,ay,bx,by){var x=Math.min(ax,bx),y=Math.min(ay,by),w=Math.abs(bx-ax),h=Math.abs(by-ay);
        sel.style.left=x+'px';sel.style.top=y+'px';sel.style.width=w+'px';sel.style.height=h+'px';return{x:x,y:y,w:w,h:h};}
      addEventListener('mousedown',function(e){drawing=true;sx=e.clientX;sy=e.clientY;sel.style.display='block';hint.style.display='none';draw(sx,sy,sx,sy);});
      addEventListener('mousemove',function(e){if(drawing)draw(sx,sy,e.clientX,e.clientY);});
      addEventListener('mouseup',function(e){if(!drawing)return;drawing=false;var b=draw(sx,sy,e.clientX,e.clientY);
        var W=document.documentElement.clientWidth,H=document.documentElement.clientHeight;
        if(b.w<8||b.h<8){window.snip.cancel();return;}
        window.snip.submit({xRatio:b.x/W,yRatio:b.y/H,wRatio:b.w/W,hRatio:b.h/H});});
      addEventListener('keydown',function(e){if(e.key==='Escape')window.snip.cancel();});
    </script></body></html>`;
}

// Capture one display at full native resolution (DIP size × scaleFactor) so the
// OCR sees crisp text rather than a downscaled thumbnail.
async function captureDisplayImage(display: Electron.Display): Promise<Electron.NativeImage> {
  const thumbnailSize = {
    width: Math.round(display.size.width * display.scaleFactor),
    height: Math.round(display.size.height * display.scaleFactor)
  };
  const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize });
  const selected =
    sources.find((source) => source.display_id === String(display.id) && !source.thumbnail.isEmpty()) ||
    sources.find((source) => !source.thumbnail.isEmpty());

  if (!selected || selected.thumbnail.isEmpty()) {
    throw new Error("SCREEN_CAPTURE_EMPTY");
  }

  return selected.thumbnail;
}

// Show the frozen screenshot full-screen and resolve with the user's selection
// (as ratios) or null if cancelled. Always tears the overlay down.
function runSnipOverlay(display: Electron.Display, screenshotDataUrl: string): Promise<SnipRect | null> {
  return new Promise((resolve) => {
    const overlay = new BrowserWindow({
      x: display.bounds.x,
      y: display.bounds.y,
      width: display.bounds.width,
      height: display.bounds.height,
      frame: false,
      transparent: false,
      backgroundColor: "#000000",
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      show: false,
      hasShadow: false,
      enableLargerThanScreen: true,
      webPreferences: {
        preload: path.join(__dirname, "overlay-preload.js"),
        contextIsolation: true,
        nodeIntegration: false
      }
    });

    overlay.setBounds(display.bounds);
    overlay.setAlwaysOnTop(true, "screen-saver");

    let settled = false;
    const finish = (rect: SnipRect | null) => {
      if (settled) {
        return;
      }
      settled = true;
      ipcMain.removeListener("snip:submit", onSubmit);
      ipcMain.removeListener("snip:cancel", onCancel);
      if (!overlay.isDestroyed()) {
        overlay.close();
      }
      resolve(rect);
    };
    const onSubmit = (_event: Electron.IpcMainEvent, rect: SnipRect) => finish(rect);
    const onCancel = () => finish(null);

    ipcMain.on("snip:submit", onSubmit);
    ipcMain.on("snip:cancel", onCancel);
    overlay.on("closed", () => finish(null));

    overlay.webContents.on("did-finish-load", () => {
      overlay.webContents.send("snip:image", screenshotDataUrl);
      overlay.show();
      overlay.focus();
    });

    overlay.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(snipOverlayHtml())}`);
  });
}

// Light, non-destructive cleanup. No chrome-stripping or parsing — the snip
// already scopes the text, so we only normalize whitespace and drop blank lines.
function tidyOcrText(text: string): string {
  return text
    .replace(/[‎‏‪-‮]/g, "")
    .replace(/\r/g, "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n")
    .trim();
}

async function readScreenContext(): Promise<ReadScreenContextResult> {
  readLog("start");

  const cursorPoint = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursorPoint) || screen.getPrimaryDisplay();
  readLog("display", `id=${display.id} size=${display.size.width}x${display.size.height} scale=${display.scaleFactor}`);

  const wasVisible = Boolean(mainWindow?.isVisible());
  if (wasVisible) {
    readLog("hide-kibo");
    mainWindow?.hide();
    await new Promise((resolve) => setTimeout(resolve, 220));
  }

  let image: Electron.NativeImage;
  try {
    image = await captureDisplayImage(display);
    const size = image.getSize();
    readLog("capture-done", `size=${size.width}x${size.height}`);
  } catch (error) {
    if (wasVisible) {
      mainWindow?.showInactive();
    }
    readLog("capture-failed", `error=${(error as Error).message}`);
    return {
      ok: false,
      source: "none",
      context: "",
      error: "Screen capture failed. Try again, or paste the conversation into the box below."
    };
  }

  let rect: SnipRect | null = null;
  try {
    readLog("overlay", "awaiting region selection");
    rect = await runSnipOverlay(display, image.toDataURL());
  } finally {
    if (wasVisible) {
      readLog("restore-kibo");
      mainWindow?.showInactive();
    }
  }

  if (!rect) {
    readLog("cancelled");
    return { ok: false, source: "none", context: "", error: "Selection cancelled." };
  }

  const size = image.getSize();
  const crop = {
    x: Math.max(0, Math.min(size.width - 1, Math.round(rect.xRatio * size.width))),
    y: Math.max(0, Math.min(size.height - 1, Math.round(rect.yRatio * size.height))),
    width: Math.max(1, Math.round(rect.wRatio * size.width)),
    height: Math.max(1, Math.round(rect.hRatio * size.height))
  };
  crop.width = Math.min(crop.width, size.width - crop.x);
  crop.height = Math.min(crop.height, size.height - crop.y);
  readLog("crop", `region=${crop.width}x${crop.height} at ${crop.x},${crop.y}`);

  const cropped = image.crop(crop);
  const rawText = await ocrImage(cropped);
  const text = tidyOcrText(rawText);
  readLog("ocr", `rawChars=${rawText.length} cleanedChars=${text.length} lines=${text ? text.split("\n").length : 0}`);
  if (DEBUG_RAW_TEXT) {
    readLog("ocr-raw", `text=${JSON.stringify(text.slice(0, 4000))}`);
  }

  if (!text) {
    readLog("done", "source=ocr ok=false (empty)");
    return {
      ok: false,
      source: "ocr",
      context: "",
      error: "No text found in that selection. Make sure the messages are clearly visible, then try again.",
      debug: { captureType: "snip-region", ocrChars: rawText.length, cleanedChars: 0 }
    };
  }

  const lines = text.split("\n");
  readLog("done", "source=ocr ok=true");
  return {
    ok: true,
    source: "ocr",
    context: text,
    detectedMessage: lines[lines.length - 1] || text.slice(0, 200),
    confidence: 0.9,
    debug: {
      captureType: "snip-region",
      ocrChars: rawText.length,
      cleanedChars: text.length,
      messageCount: lines.length
    }
  };
}

// Parse only what the model returned. Never substitute local fallback replies
// here — that decision belongs to the generate-replies handler so the online
// and offline paths stay distinct (empty output must look empty, not local).
function parseReplies(text: string) {
  try {
    const cleaned = text.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
    const parsed = JSON.parse(cleaned) as { replies?: string[] };
    if (Array.isArray(parsed.replies) && parsed.replies.length) {
      return parsed.replies.map((reply) => String(reply).trim()).filter(Boolean).slice(0, 3);
    }
  } catch {
    // Plain text fallback below.
  }

  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/^[-*\d.)\s"]+/, "").replace(/"$/, "").trim())
    .filter((line) => line.length > 20)
    .slice(0, 3);
}

function assertGeneratedReplies(replies: string[], rawText: string) {
  const cleaned = replies.map((reply) => reply.trim()).filter(Boolean);

  if (cleaned.length < 3) {
    throw new Error(rawText ? "OpenAI returned fewer than 3 usable replies." : "OpenAI returned an empty response.");
  }

  return cleaned.slice(0, 3);
}

// Only learns the user's own tone preferences. It deliberately does NOT store the
// pasted conversation context (the other person's messages): per-contact style is
// learned exclusively through the explicit "Learn a texting style" import.
function learnReplyStyleFromPayload(payload: ReplyPayload) {
  const memory = getMemory();

  if (payload.tone && !memory.favoriteTones.includes(payload.tone)) {
    memory.favoriteTones.push(payload.tone);
    saveMemory(memory);
  }
}

function learnAcceptedWritingSample(text: string) {
  const trimmed = text.trim();

  if (!trimmed || trimmed.length > 700) {
    return;
  }

  const memory = getMemory();

  if (!memory.writingSamples.includes(trimmed)) {
    memory.writingSamples.push(trimmed);
  }

  const preference = "Accepted replies should sound like the user's chosen drafts: concise, natural, and not overproduced.";
  if (!memory.preferences.includes(preference)) {
    memory.preferences.push(preference);
  }

  saveMemory(memory);
}

// ── Deep links (post-Stripe-checkout return) ───────────────────────────────────
// Stripe redirects to the https billing-return Edge Function, which bounces to
// kibo://billing/<status>. We register the scheme and, on receiving it, surface
// the window and refresh account + usage (the subscription may have just changed).
const DEEP_LINK_SCHEME = "kibo";

function registerDeepLinks() {
  if (process.defaultApp && process.argv.length >= 2) {
    app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME, process.execPath, [path.resolve(process.argv[1])]);
  } else {
    app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME);
  }
}

function findDeepLink(argv: string[]): string | undefined {
  return argv.find((arg) => arg.startsWith(`${DEEP_LINK_SCHEME}://`));
}

async function refreshAndPushAccountUsage() {
  try {
    // The Stripe webhook may have just changed the tier; re-read and push both the
    // account state and the usage snapshot so the UI reflects the new plan.
    const state = await getAccountState();
    sendToRenderer("kiboAuth:state", state);
    const usage = await getUsageState(Boolean(getApiKey()));
    if (usage) sendToRenderer("kiboBilling:usage", usage);
  } catch (error) {
    logger.warn(`[kibo-billing] post-checkout refresh failed: ${(error as Error).message}`);
  }
}

function handleDeepLink(url: string) {
  try {
    const parsed = new URL(url);
    if (parsed.hostname !== "billing") return;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.focus();
      reassertAlwaysOnTop();
    }
    void refreshAndPushAccountUsage();
  } catch {
    // Malformed deep link — ignore.
  }
}

// Single-instance lock: when the OS opens a kibo:// link it launches a second
// instance, which forwards its argv to the running one instead of starting fresh.
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv) => {
    const url = findDeepLink(argv);
    if (url) {
      handleDeepLink(url);
    } else if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.focus();
    }
  });
  // macOS delivers deep links via open-url.
  app.on("open-url", (event, url) => {
    event.preventDefault();
    handleDeepLink(url);
  });
}

app.whenReady().then(async () => {
  // Diagnostics are opt-in: only persist crash breadcrumbs when the user enabled
  // analytics. Handlers are always installed so the logger still records crashes.
  errorReporter.setEnabled(analyticsEnabled());
  errorReporter.install();

  // Supabase auth IPC. Tokens stay in the main process; only AccountState crosses
  // to the renderer (see electron/authIpc.ts).
  registerAuth(sendToRenderer);

  // Billing IPC (usage + Stripe checkout/portal). hasPersonalKey decides whether
  // the signed-in user is metered (own key = unmetered).
  registerBilling(() => Boolean(getApiKey()));
  registerDeepLinks();

  createWindow();

  // Cold start via deep link: Windows passes the kibo:// URL in argv on first
  // launch, so handle it once the renderer is ready to receive the pushed state.
  const initialDeepLink = findDeepLink(process.argv);
  if (initialDeepLink) {
    mainWindow?.webContents.once("did-finish-load", () => handleDeepLink(initialDeepLink));
  }
  migrateContactsToProfiles();
  startActiveWindowWatcher();
  const onDisplayChange = () => {
    clampMainWindowToVisibleWorkArea();
    reassertAlwaysOnTop();
  };
  screen.on("display-metrics-changed", onDisplayChange);
  screen.on("display-added", onDisplayChange);
  screen.on("display-removed", onDisplayChange);

  globalShortcut.register("CommandOrControl+Shift+B", () => {
    setExpanded(true);
    mainWindow?.webContents.send("kibo:open-menu");
  });

  globalShortcut.register("CommandOrControl+Shift+Space", async () => {
    const text = await captureSelectedText();
    setExpanded(true);
    mainWindow?.webContents.send("kibo:captured-context", text);
  });

  // Summon Kibo's reply panel from anywhere and raise it to the foreground, even
  // when it has been collapsed or pushed behind another window.
  globalShortcut.register("CommandOrControl+Shift+L", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      reassertAlwaysOnTop();
    }
    setExpanded(true);
    mainWindow?.webContents.send("kibo:open-menu");
  });
});

app.on("window-all-closed", () => {
  // Keep Kibo available through global shortcuts until the user explicitly quits.
});

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
  if (activeWindowPoller) {
    clearInterval(activeWindowPoller);
  }
});

ipcMain.handle("kibo:set-expanded", (_event, expanded: boolean) => {
  setExpanded(expanded);
  return expanded;
});

// Absolute-anchored drag. The renderer streams the raw pointer screen position;
// the window is always placed at anchor.window + (pointer - anchor.pointer).
// Because every move is computed from the same start anchor (not a running sum
// of deltas), frames the OS clamps away never desync the drag, and the window
// self-heals the instant the pointer comes back inside the work area — fixing
// the upward drift and the "can't drag down again" lock-up.
ipcMain.on("kibo:drag-start", (_event, pointer: { x: number; y: number }) => {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }

  // A drag owns position outright: kill any easing that would fight it.
  cancelBoundsAnimation();
  const bounds = mainWindow.getBounds();
  dragAnchor = { pointerX: pointer.x, pointerY: pointer.y, winX: bounds.x, winY: bounds.y };
});

ipcMain.on("kibo:drag-move", (_event, pointer: { x: number; y: number }) => {
  if (!mainWindow || mainWindow.isDestroyed() || !dragAnchor) {
    return;
  }

  const current = mainWindow.getBounds();
  // Clamp to the display under the pointer so dragging across monitors still works.
  const cursorDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const workArea = cursorDisplay?.workArea || screen.getDisplayMatching(current).workArea;
  const next = clampWindowBounds(
    {
      ...current,
      x: dragAnchor.winX + Math.round(pointer.x - dragAnchor.pointerX),
      y: dragAnchor.winY + Math.round(pointer.y - dragAnchor.pointerY)
    },
    workArea
  );

  mainWindow.setBounds(next, false);
});

ipcMain.on("kibo:drag-end", () => {
  dragAnchor = null;
});

ipcMain.handle("kibo:capture-selection", async () => captureSelectedText());

ipcMain.handle("kibo:copy", (_event, text: string) => {
  clipboard.writeText(text || "");
  learnAcceptedWritingSample(text || "");
  analyticsStore.record(analyticsEnabled(), "reply_copied");
  return true;
});

ipcMain.handle("kibo:paste", async (_event, text: string) => {
  learnAcceptedWritingSample(text || "");
  const pasted = await pasteText(text || "");
  analyticsStore.record(analyticsEnabled(), "reply_pasted", { status: pasted ? "ok" : "no-target" });
  return pasted;
});

ipcMain.handle("kibo:get-memory", () => getMemory());

ipcMain.handle("kibo:save-memory", (_event, memory: KiboMemory) => saveMemory(memory));

ipcMain.handle("kibo:get-settings", () => publicSettings());

ipcMain.handle("kibo:save-settings", async (_event, payload: { apiKey?: string; model?: string }) => {
  const model = normalizeModel(payload.model || getSettings().model || DEFAULT_MODEL);

  // Persist the model regardless of key validity.
  saveSettings({ ...getSettings(), model });

  let keyValidation: ApiKeyValidation | undefined;

  if (payload.apiKey !== undefined) {
    const candidate = payload.apiKey.trim();

    if (!candidate) {
      setApiKey("");
    } else {
      keyValidation = await validateApiKey(candidate);
      // Store the key only if OpenAI verified it, or if it is well-formed but we
      // could not reach OpenAI (likely offline) so the user is not blocked. A
      // malformed key, or one OpenAI rejected (401), is NOT saved so the field
      // stays actionable.
      if (keyValidation.valid || (keyValidation.formatOk && !keyValidation.reachedOpenAI)) {
        setApiKey(candidate);
      }
    }
  }

  return { ...publicSettings(), keyValidation };
});

// Capture Text entry point: snip a region -> local OCR -> editable text. Wrapped so
// a capture/OCR failure surfaces as a clean error result instead of crashing.
ipcMain.handle("kibo:read-screen-context", async (): Promise<ReadScreenContextResult> => {
  try {
    return await readScreenContext();
  } catch (error) {
    const message = (error as Error).message || String(error);
    readLog("fail", `error=${message}`);
    return {
      ok: false,
      source: "none",
      context: "",
      error: `Screen read failed: ${message}. Copy the conversation and paste it into the box below.`
    };
  }
});

ipcMain.handle("kibo:get-context-settings", () => getContextSettings());

ipcMain.handle("kibo:set-context-settings", (_event, next: ContextSettings) => saveContextSettings(next));

ipcMain.handle("kibo:list-contact-profiles", (): ContactStyleProfile[] => learningStore.list());

ipcMain.handle("kibo:get-contact-profile", (_event, person: string): ContactStyleProfile | null =>
  learningStore.read(learningStore.computeContactId(person || ""))
);

ipcMain.handle(
  "kibo:learn-from-examples",
  (_event, input: { person: string; relationship?: string; text: string }): LearnFromExamplesResult =>
    analyzeConversationExamples(input)
);

ipcMain.handle("kibo:delete-contact-profile", (_event, person: string) => {
  learningStore.delete(learningStore.computeContactId(person || ""));
  return true;
});

ipcMain.handle("kibo:delete-all-profiles", () => {
  learningStore.deleteAll();
  return true;
});

ipcMain.handle("kibo:normalize-context", (_event, text: string) => inspectConversationContext(text || ""));

ipcMain.handle("kibo:generate-replies", async (_event, payload: ReplyPayload) => {
  const rawContext = payload.context || payload.message;
  analyticsStore.record(analyticsEnabled(), "generate_requested", {
    hadPerson: Boolean(payload.person?.trim()),
    tone: payload.tone || "unspecified"
  });

  // Pre-gate: if the user is metered and already at their monthly cap, show the
  // paywall immediately without spending any OpenAI calls (validation included).
  const hasOwnKey = Boolean(getApiKey());
  const usageBefore = await getUsageState(hasOwnKey);
  if (
    usageBefore &&
    usageBefore.metered &&
    usageBefore.limit !== null &&
    usageBefore.remaining !== null &&
    usageBefore.remaining <= 0
  ) {
    analyticsStore.record(analyticsEnabled(), "generate_blocked", { status: "limit_reached" });
    sendToRenderer("kiboBilling:usage", usageBefore);
    return {
      replies: [],
      blocked: true,
      limitReached: true,
      usage: usageBefore,
      error: "You've used all your replies for this month. Upgrade to Pro for more."
    };
  }

  const budgetedContext = budgetConversationContext(rawContext);
  const preflight = await validateConversationWithOpenAI(rawContext, budgetedContext.validation);
  const validation = preflight.validation;

  if (validation.status === "invalid") {
    analyticsStore.record(analyticsEnabled(), "generate_blocked", { status: validation.status });
    return {
      replies: [],
      offline: false,
      blocked: true,
      validation,
      error: validation.message
    };
  }

  if (validation.status === "uncertain" && !payload.contextConfirmed) {
    analyticsStore.record(analyticsEnabled(), "generate_blocked", { status: validation.status });
    return {
      replies: [],
      offline: false,
      blocked: true,
      validation,
      error: validation.message
    };
  }

  learnReplyStyleFromPayload(payload);
  const memory = getMemory();
  const latestMessage = budgetedContext.latestMessage || latestReplyTarget(rawContext);
  const conversationContextForPrompt =
    budgetedContext.text || cleanConversationContext(rawContext).slice(-MAX_COMPLETE_CONTEXT_CHARS);
  const userDraft = parseChatTranscript(rawContext).messages
    .filter((message) => /visible draft/i.test(message.sender))
    .at(-1)?.text || "";

  // Inject stored contact profile when the person is known, so replies are tailored to that relationship.
  const contact = payload.person ? memory.contacts[payload.person] : undefined;
  const contactLines: string[] = [];
  if (contact) {
    if (contact.lastTone) contactLines.push(`Known tone with ${payload.person}: ${contact.lastTone}`);
    if (contact.notes?.length) contactLines.push(`Notes about ${payload.person}: ${contact.notes.slice(-3).join("; ")}`);
    if (contact.phrases?.length) contactLines.push(`${payload.person}'s phrases: ${contact.phrases.join(", ")}`);
    if (contact.typicalLength) contactLines.push(`${payload.person} usually sends ${contact.typicalLength} messages`);
    if (contact.formality) contactLines.push(`Formality level with ${payload.person}: ${contact.formality}`);
  }

  // Learned per-contact style profile (abstract stats always; raw examples only
  // when the user opted in). This is the new accessibility-era learning layer.
  contactLines.push(...buildContactStyleLines(payload.person));

  const prompt = [
    {
      role: "user",
      content: [
        "Generate exactly 3 text replies.",
        "Return JSON only in this shape: {\"replies\":[\"...\",\"...\",\"...\"]}.",
        "Each reply should be sendable as-is, natural, and under 45 words.",
        "Make the replies sound like a real person wrote them, not a customer support macro.",
        "Do not give generic reassurance unless it directly answers the latest message.",
        "Use the user's answers as hard constraints: relationship, tone, and desired outcome must noticeably shape every reply.",
        "If the latest message is an invite or plan, reply directly to the plan. If the context includes a draft in the compose box, improve that draft instead of ignoring it.",
        "Use the provided context budget. Recent messages are more important than old context.",
        JSON.stringify(
          {
            person: payload.person || "unknown",
            relationship: payload.relationship || "unknown",
            tone: payload.tone,
            desiredOutcome: payload.outcome || "unknown",
            latestMessageToAnswer: latestMessage || "not provided",
            visibleUserDraftToImprove: userDraft || "",
            contextStrategy: budgetedContext.strategy,
            conversationContext: conversationContextForPrompt || "not provided",
            contactMemory: contactLines
          },
          null,
          2
        )
      ].join("\n")
    }
  ];

  // Centralized online/offline decision: we go offline ONLY when the API call
  // genuinely fails — missing key, HTTP error, or an empty/invalid response
  // (assertGeneratedReplies throws when the model returned fewer than 3 usable
  // replies). Imperfect OCR, missing contact style, or thin context never force
  // fallback; they just shape the prompt above.
  lastProxyUsage = null;
  try {
    const text = await callOpenAIInput(prompt, 2000, [DEFAULT_MODEL, "gpt-4.1-mini"], { kind: "generate" });
    const replies = assertGeneratedReplies(parseReplies(text), text);
    logger.info(`[kibo-openai] online reply delivered count=${replies.length}`);
    analyticsStore.record(analyticsEnabled(), "generate_succeeded", {
      messageCount: budgetedContext.messageCount || 0
    });

    // Metered (hosted-key) users: refresh the usage counter in the UI.
    if (!hasOwnKey) {
      const usageAfter = lastProxyUsage ?? (await getUsageState(false));
      if (usageAfter) sendToRenderer("kiboBilling:usage", usageAfter);
      return { replies, offline: false, usage: usageAfter };
    }
    return { replies, offline: false };
  } catch (error) {
    // Hitting the monthly cap is NOT an offline situation — surface the paywall
    // so the renderer can prompt an upgrade instead of showing fallback drafts.
    if (error instanceof LimitReachedError) {
      analyticsStore.record(analyticsEnabled(), "generate_blocked", { status: "limit_reached" });
      if (error.usage) sendToRenderer("kiboBilling:usage", error.usage);
      return {
        replies: [],
        blocked: true,
        limitReached: true,
        usage: error.usage,
        error: error.message
      };
    }
    logger.info(`[kibo-openai] FALLBACK triggered: ${String((error as Error).message || error)}`);
    analyticsStore.record(analyticsEnabled(), "generate_offline");
    return {
      replies: [],
      fallbackReplies: fallbackReplies(payload),
      offline: true,
      error: userFacingOpenAIError(error)
    };
  }
});

// Inline refinement of a single generated reply (shorter / warmer / fix grammar…).
ipcMain.handle("kibo:refine-reply", async (_event, input: RefineReplyInput) => {
  const result = await refineReply(input);
  if (result.ok) {
    analyticsStore.record(analyticsEnabled(), "reply_refined", { instruction: input.instruction });
  }
  return result;
});

// Best-effort auto-detect of relationship/tone/outcome so the reply form pre-fills.
ipcMain.handle("kibo:suggest-context", async (_event, context: string): Promise<SuggestedContext> => {
  const suggestion = await suggestReplyContext(context || "");
  if (suggestion.tone || suggestion.relationship || suggestion.outcome) {
    analyticsStore.record(analyticsEnabled(), "context_autodetect", { tone: suggestion.tone || "none" });
  }
  return suggestion;
});

// Renderer-driven funnel events. No-ops unless the user opted into analytics.
ipcMain.handle("kibo:record-event", (_event, name: AnalyticsEventName, meta?: AnalyticsMeta) => {
  analyticsStore.record(analyticsEnabled(), name, meta);
  return true;
});

ipcMain.handle("kibo:get-analytics", () => analyticsStore.snapshot(analyticsEnabled()));

ipcMain.handle("kibo:clear-analytics", () => {
  analyticsStore.clear();
  return analyticsStore.snapshot(analyticsEnabled());
});

// Accept/reject a reply: fold it into the contact's learned profile and record the
// outcome for the acceptance-rate metric.
ipcMain.handle(
  "kibo:record-reply-feedback",
  (
    _event,
    input: { person?: string; incoming?: string; reply: string; tone?: string; outcomeSignal: "positive" | "negative" }
  ) => {
    if (input.person?.trim()) {
      learningStore.recordOutcome({
        person: input.person.trim(),
        incoming: input.incoming || "",
        reply: input.reply || "",
        tone: input.tone,
        outcomeSignal: input.outcomeSignal
      });
    }
    analyticsStore.record(
      analyticsEnabled(),
      input.outcomeSignal === "negative" ? "reply_rejected" : "reply_accepted"
    );
    return true;
  }
);

// First-run wizard completion.
ipcMain.handle("kibo:complete-onboarding", () => {
  saveSettings({ ...getSettings(), onboardingComplete: true });
  return publicSettings();
});

// Single opt-in diagnostics toggle: governs both local analytics and error logging.
ipcMain.handle("kibo:set-analytics-enabled", (_event, enabled: boolean) => {
  saveSettings({ ...getSettings(), analyticsEnabled: Boolean(enabled) });
  errorReporter.setEnabled(Boolean(enabled));
  return publicSettings();
});

ipcMain.handle("kibo:quit", () => {
  app.quit();
});