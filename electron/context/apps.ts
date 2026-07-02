// Maps a foreground-window title to a known app id and decides whether Kibo is
// allowed to read it. The detection layer only ever inspects whitelisted apps
// (privacy requirement), so an unknown or non-whitelisted app reads nothing.

export type KnownApp = {
  id: string;
  label: string;
  // Matched against the foreground window title (case-insensitive).
  titlePattern: RegExp;
  // True for apps that render in a browser tab — accessibility extraction goes
  // through the browser document tree, and these fall back to OCR more often.
  browserBased?: boolean;
};

// Order matters: the first match wins, so put more specific patterns first.
export const KNOWN_APPS: KnownApp[] = [
  { id: "whatsapp", label: "WhatsApp", titlePattern: /whatsapp/i },
  { id: "telegram", label: "Telegram", titlePattern: /telegram/i },
  { id: "signal", label: "Signal", titlePattern: /\bsignal\b/i },
  { id: "discord", label: "Discord", titlePattern: /discord/i },
  { id: "slack", label: "Slack", titlePattern: /slack/i },
  { id: "teams", label: "Microsoft Teams", titlePattern: /\bteams\b/i },
  { id: "messenger", label: "Messenger", titlePattern: /messenger|facebook/i },
  { id: "instagram", label: "Instagram", titlePattern: /instagram/i },
  { id: "imessage", label: "iMessage", titlePattern: /\b(imessage|messages)\b/i },
  { id: "outlook", label: "Outlook", titlePattern: /outlook/i },
  { id: "gmail", label: "Gmail", titlePattern: /gmail|google mail/i, browserBased: true },
  { id: "linkedin", label: "LinkedIn", titlePattern: /linkedin/i, browserBased: true },
];

export const UNKNOWN_APP_ID = "unknown";

// Apps Kibo is allowed to read out of the box. The user can edit this in
// Settings; everything not listed is ignored.
export const DEFAULT_WHITELIST: string[] = [
  "whatsapp",
  "telegram",
  "signal",
  "discord",
  "slack",
  "teams",
  "messenger",
  "instagram",
  "imessage",
  "outlook",
  "gmail",
];

export function classifyApp(windowTitle: string): KnownApp | null {
  const title = (windowTitle || "").trim();

  if (!title) {
    return null;
  }

  return KNOWN_APPS.find((app) => app.titlePattern.test(title)) || null;
}

export function isWhitelisted(app: KnownApp | null, whitelist: string[]): boolean {
  return Boolean(app && whitelist.includes(app.id));
}
