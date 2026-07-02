import { app, safeStorage } from "electron";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  ContactStyleProfile,
  IngestConversationInput,
  MessagePair,
  RecordReplyOutcomeInput
} from "./types";

// Per-contact style profiles, one encrypted file each under
// <userData>/profiles/<contactId>.bin. Encryption reuses Electron safeStorage
// (same mechanism as the API key in main.ts). When OS encryption is unavailable
// we keep profiles in memory for the session only and never write plaintext —
// mirroring the API-key fallback so we never persist sensitive data unencrypted.

const MAX_EXAMPLES = 25;
const MAX_TONES = 8;

function emojiCount(text: string): number {
  return (text.match(/\p{Extended_Pictographic}/gu) || []).length;
}

function lengthBucket(reply: string): ContactStyleProfile["preferredLength"] {
  const words = reply.trim().split(/\s+/).filter(Boolean).length;
  if (words <= 12) return "short";
  if (words <= 40) return "medium";
  return "long";
}

function directnessOf(reply: string): NonNullable<ContactStyleProfile["directness"]> {
  const hedges = /\b(maybe|perhaps|i think|i guess|sort of|kind of|just|sorry|if that'?s ok|no worries)\b/i;
  if (hedges.test(reply)) return "soft";
  const words = reply.trim().split(/\s+/).filter(Boolean).length;
  if (words <= 8 && !/\?$/.test(reply.trim())) return "blunt";
  return "balanced";
}

function mode<T extends string>(values: T[], fallback: T): T {
  if (!values.length) return fallback;
  const counts = new Map<T, number>();
  for (const value of values) {
    counts.set(value, (counts.get(value) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
}

// Aggregate scalar style fields from accumulated successful replies so the
// profile reflects the running pattern, not just the latest message.
function deriveStats(replies: string[]): Pick<ContactStyleProfile, "preferredLength" | "emojiFrequency" | "directness"> {
  const sample = replies.slice(-MAX_EXAMPLES);
  const preferredLength = mode(sample.map(lengthBucket), "medium");
  const directness = mode(sample.map(directnessOf), "balanced");

  const avgEmoji = sample.length
    ? sample.reduce((sum, reply) => sum + emojiCount(reply), 0) / sample.length
    : 0;
  const emojiFrequency: ContactStyleProfile["emojiFrequency"] =
    avgEmoji === 0 ? "none" : avgEmoji < 0.5 ? "low" : avgEmoji < 1.5 ? "medium" : "high";

  return { preferredLength, emojiFrequency, directness };
}

// Coarse, local tone inference from the user's own messages. Deliberately
// heuristic (no API call): each hint that appears across the sample is surfaced,
// most-frequent first, so the profile reflects how the user actually writes to
// this person rather than a single label.
const TONE_HINTS: Array<{ tone: string; re: RegExp }> = [
  { tone: "playful", re: /\b(lol|lmao|haha+|hehe|jk|omg|lowkey|ngl)\b|😂|😜|😅/iu },
  { tone: "warm", re: /\b(thanks|thank you|appreciate|glad|happy|aw+|sweet|love it)\b|😊|🙂|❤/iu },
  { tone: "affectionate", re: /\b(babe|hon|honey|dear|love you|miss you|xx)\b|❤|😘|🥰/iu },
  { tone: "apologetic", re: /\b(sorry|my bad|apolog|didn'?t mean|i feel bad)\b/iu },
  { tone: "direct", re: /\b(no|yep|yes|nope|sure|done|on it|need|now|asap)\b/iu },
  { tone: "formal", re: /\b(regards|sincerely|kindly|would you mind|could you please|noted)\b/iu }
];

function inferTones(messages: string[]): string[] {
  const scored = TONE_HINTS.map(({ tone, re }) => ({
    tone,
    hits: messages.filter((message) => re.test(message)).length
  })).filter((entry) => entry.hits > 0);

  scored.sort((a, b) => b.hits - a.hits);
  return scored.slice(0, 3).map((entry) => entry.tone);
}

const STOP_WORDS = new Set([
  "the", "a", "an", "and", "or", "but", "if", "to", "of", "in", "on", "for", "is", "am", "are",
  "was", "were", "be", "been", "it", "its", "this", "that", "you", "your", "i", "im", "me", "my",
  "we", "us", "he", "she", "they", "them", "do", "did", "does", "so", "just", "not", "no", "yes",
  "at", "by", "as", "with", "from", "up", "out", "ok", "okay", "got", "get", "can", "will", "would"
]);

function topVocabulary(messages: string[], limit = 8): string[] {
  const counts = new Map<string, number>();
  for (const message of messages) {
    for (const rawToken of message.toLowerCase().split(/[^a-z0-9'’]+/)) {
      const token = rawToken.replace(/['’]/g, "");
      if (token.length < 3 || STOP_WORDS.has(token) || /^\d+$/.test(token)) {
        continue;
      }
      counts.set(token, (counts.get(token) || 0) + 1);
    }
  }
  return [...counts.entries()]
    .filter(([, count]) => count > 1)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([token]) => token);
}

function commonOpeners(messages: string[], limit = 4): string[] {
  const counts = new Map<string, number>();
  for (const message of messages) {
    const opener = message.trim().toLowerCase().split(/\s+/).slice(0, 2).join(" ");
    if (opener.length < 2) {
      continue;
    }
    counts.set(opener, (counts.get(opener) || 0) + 1);
  }
  return [...counts.entries()]
    .filter(([, count]) => count > 1)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([opener]) => opener);
}

function avgWords(messages: string[]): number {
  if (!messages.length) return 0;
  const total = messages.reduce((sum, message) => sum + message.trim().split(/\s+/).filter(Boolean).length, 0);
  return Math.round(total / messages.length);
}

function rememberAlias(profile: ContactStyleProfile, name: string) {
  const alias = name.trim();
  const displayName = (profile.displayName || "").trim();

  if (!alias || !displayName || alias.toLowerCase() === displayName.toLowerCase()) {
    return;
  }

  const aliases = profile.aliases || [];
  if (!aliases.some((existing) => existing.toLowerCase() === alias.toLowerCase())) {
    profile.aliases = [...aliases, alias].slice(-8);
  }
}

// Parse a clock time from a timestamp string into minutes-of-day. Returns null
// for shapes we cannot read; cadence is strictly best-effort.
function clockMinutes(timestamp?: string): number | null {
  if (!timestamp) return null;
  const match = timestamp.match(/(\d{1,2}):(\d{2})\s*(am|pm)?/i);
  if (!match) return null;
  let hours = Number(match[1]);
  const minutes = Number(match[2]);
  const meridiem = match[3]?.toLowerCase();
  if (meridiem === "pm" && hours < 12) hours += 12;
  if (meridiem === "am" && hours === 12) hours = 0;
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

function describeCadence(timestamps: Array<string | undefined>): string | undefined {
  const minutes = timestamps.map(clockMinutes).filter((value): value is number => value !== null);
  if (minutes.length < 2) {
    return undefined;
  }

  const gaps: number[] = [];
  for (let index = 1; index < minutes.length; index += 1) {
    const gap = minutes[index] - minutes[index - 1];
    if (gap >= 0 && gap < 720) {
      gaps.push(gap);
    }
  }
  if (!gaps.length) {
    return undefined;
  }

  const avgGap = gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length;
  if (avgGap < 2) return "rapid back-and-forth (replies within a couple of minutes)";
  if (avgGap < 30) return "steady pace (replies within roughly half an hour)";
  return "relaxed/asynchronous (often replies after a while)";
}

export class LearningStore {
  // Session-only fallback when OS encryption is unavailable.
  private readonly sessionStore = new Map<string, ContactStyleProfile>();

  private get encryptionAvailable(): boolean {
    return safeStorage.isEncryptionAvailable();
  }

  private profilesDir(): string {
    const dir = path.join(app.getPath("userData"), "profiles");
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  private profilePath(contactId: string): string {
    return path.join(this.profilesDir(), `${contactId}.bin`);
  }

  // Stable id so the same person maps to one profile across sessions. The raw
  // handle/name is hashed, never stored in clear in the filename (privacy).
  computeContactId(key: string, appId?: string): string {
    const normalized = `${(key || "unknown").trim().toLowerCase()}|${(appId || "").trim().toLowerCase()}`;
    return crypto.createHash("sha256").update(normalized).digest("hex").slice(0, 16);
  }

  read(contactId: string): ContactStyleProfile | null {
    if (!this.encryptionAvailable) {
      return this.sessionStore.get(contactId) || null;
    }

    try {
      const filePath = this.profilePath(contactId);
      if (!fs.existsSync(filePath)) return null;
      const decrypted = safeStorage.decryptString(fs.readFileSync(filePath));
      return JSON.parse(decrypted) as ContactStyleProfile;
    } catch {
      // Unreadable (e.g. encrypted under a different OS profile) — ignore.
      return null;
    }
  }

  private write(profile: ContactStyleProfile) {
    if (!this.encryptionAvailable) {
      this.sessionStore.set(profile.contactId, profile);
      return;
    }
    const encrypted = safeStorage.encryptString(JSON.stringify(profile));
    fs.writeFileSync(this.profilePath(profile.contactId), encrypted);
  }

  list(): ContactStyleProfile[] {
    if (!this.encryptionAvailable) {
      return [...this.sessionStore.values()];
    }

    const dir = this.profilesDir();
    const profiles: ContactStyleProfile[] = [];
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith(".bin")) continue;
      const profile = this.read(file.slice(0, -4));
      if (profile) profiles.push(profile);
    }
    return profiles;
  }

  delete(contactId: string) {
    this.sessionStore.delete(contactId);
    if (this.encryptionAvailable) {
      try {
        fs.rmSync(this.profilePath(contactId), { force: true });
      } catch {
        // ignore
      }
    }
  }

  deleteAll() {
    this.sessionStore.clear();
    if (this.encryptionAvailable) {
      try {
        fs.rmSync(this.profilesDir(), { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }

  // Fold an accepted/sent reply into the contact's profile and return the result.
  recordOutcome(input: RecordReplyOutcomeInput): ContactStyleProfile {
    const contactId = this.computeContactId(input.handle || input.person, input.app);
    const existing = this.read(contactId);

    const pair: MessagePair = {
      incoming: input.incoming || "",
      reply: input.reply || "",
      outcomeSignal: input.outcomeSignal || "positive",
      at: new Date().toISOString()
    };

    const profile: ContactStyleProfile = existing || {
      contactId,
      displayName: input.person,
      app: input.app,
      preferredLength: "medium",
      emojiFrequency: "none",
      tone: [],
      directness: "balanced",
      successfulExamples: [],
      unsuccessfulExamples: [],
      updatedAt: new Date().toISOString()
    };

    rememberAlias(profile, input.person);
    profile.displayName = input.person || profile.displayName;
    profile.app = input.app || profile.app;

    if (pair.outcomeSignal === "negative") {
      profile.unsuccessfulExamples = [...profile.unsuccessfulExamples, pair].slice(-MAX_EXAMPLES);
    } else {
      profile.successfulExamples = [...profile.successfulExamples, pair].slice(-MAX_EXAMPLES);
    }

    if (input.tone && !profile.tone.includes(input.tone)) {
      profile.tone = [...profile.tone, input.tone].slice(-MAX_TONES);
    }

    const positiveReplies = profile.successfulExamples.map((example) => example.reply).filter(Boolean);
    const stats = deriveStats(positiveReplies.length ? positiveReplies : [pair.reply]);
    profile.preferredLength = stats.preferredLength;
    profile.emojiFrequency = stats.emojiFrequency;
    profile.directness = stats.directness;
    profile.updatedAt = new Date().toISOString();

    this.write(profile);
    return profile;
  }

  // Explicit learning entry point. The user pastes a conversation with someone;
  // we analyse only those messages locally and fold the result into the profile.
  // The user's own messages are treated as "what works" with this person, while
  // the contact's messages are paired in as the incoming side of each example.
  ingestConversation(input: IngestConversationInput): ContactStyleProfile {
    const contactId = this.computeContactId(input.person, input.app);
    const existing = this.read(contactId);
    const now = new Date().toISOString();

    const userMessages = input.messages.filter((message) => message.isFromUser && message.text.trim());
    const contactMessages = input.messages.filter((message) => !message.isFromUser && message.text.trim());

    // Pair each user reply with the contact message that immediately preceded it.
    const newExamples: MessagePair[] = [];
    let lastContact = "";
    for (const message of input.messages) {
      if (!message.text.trim()) {
        continue;
      }
      if (message.isFromUser) {
        newExamples.push({ incoming: lastContact, reply: message.text.trim(), outcomeSignal: "positive", at: now });
      } else {
        lastContact = message.text.trim();
      }
    }

    const profile: ContactStyleProfile = existing || {
      contactId,
      displayName: input.person,
      preferredLength: "medium",
      emojiFrequency: "none",
      tone: [],
      directness: "balanced",
      successfulExamples: [],
      unsuccessfulExamples: [],
      updatedAt: now
    };

    rememberAlias(profile, input.person);
    profile.displayName = input.person || profile.displayName;
    profile.relationship = input.relationship?.trim() || profile.relationship;
    profile.source = "examples";
    profile.successfulExamples = [...profile.successfulExamples, ...newExamples].slice(-MAX_EXAMPLES);

    // Prefer the user's own messages for style; fall back to the whole thread so a
    // paste with no clearly-labelled "Me:" lines still yields useful insight.
    const styleSource = userMessages.length ? userMessages : input.messages;
    const styleTexts = styleSource.map((message) => message.text);

    const stats = deriveStats(styleTexts.length ? styleTexts : [""]);
    profile.preferredLength = stats.preferredLength;
    profile.emojiFrequency = stats.emojiFrequency;
    profile.directness = stats.directness;

    const inferredTones = inferTones(styleTexts);
    profile.tone = Array.from(new Set([...profile.tone, ...inferredTones])).slice(-MAX_TONES);

    profile.vocabulary = topVocabulary(styleTexts);
    profile.commonPhrases = commonOpeners(styleTexts);
    profile.avgWordsPerMessage = avgWords(styleTexts);
    profile.cadence = describeCadence(input.messages.map((message) => message.timestamp)) || profile.cadence;
    profile.exampleMessageCount = (profile.exampleMessageCount || 0) + userMessages.length + contactMessages.length;
    profile.updatedAt = now;

    this.write(profile);
    return profile;
  }
}
