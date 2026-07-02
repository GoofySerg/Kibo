import { app } from "electron";
import fs from "node:fs";
import path from "node:path";
import { logger } from "./logger";

// Local-only, opt-in funnel analytics. Stored as analytics.json under userData,
// next to settings.json/memory.json. Privacy is a hard constraint: we record only
// event NAMES and coarse, non-identifying metadata (counts, booleans). Message
// text, contact names, and API keys are never written here. Nothing is uploaded —
// this exists so the user (and the developer locally) can see whether generated
// replies are actually being used.

export type AnalyticsEventName =
  | "capture_text"
  | "context_autodetect"
  | "generate_requested"
  | "generate_succeeded"
  | "generate_blocked"
  | "generate_offline"
  | "reply_copied"
  | "reply_pasted"
  | "reply_refined"
  | "reply_accepted"
  | "reply_rejected";

export type AnalyticsMeta = Record<string, string | number | boolean>;

export type AnalyticsEvent = {
  name: AnalyticsEventName;
  at: string; // ISO
  meta?: AnalyticsMeta;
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
  acceptanceRate: number | null; // accepted / (accepted + rejected), or null when no feedback yet
  recent: AnalyticsEvent[];
};

type AnalyticsFile = {
  since: string;
  totals: Record<string, number>;
  recent: AnalyticsEvent[];
};

const MAX_RECENT = 100;
const FILE_NAME = "analytics.json";

// Coarse allowlist so a buggy caller cannot smuggle freeform text (and PII) into
// the stored metadata. Only these keys are persisted, and only primitive values.
const META_KEY_ALLOWLIST = new Set([
  "messageCount",
  "participantCount",
  "tone",
  "instruction",
  "source",
  "status",
  "estimatedTokens",
  "hadPerson",
  "confirmed"
]);

function filePath() {
  return path.join(app.getPath("userData"), FILE_NAME);
}

function emptyFile(): AnalyticsFile {
  return { since: new Date().toISOString(), totals: {}, recent: [] };
}

function sanitizeMeta(meta?: AnalyticsMeta): AnalyticsMeta | undefined {
  if (!meta) {
    return undefined;
  }

  const clean: AnalyticsMeta = {};
  for (const [key, value] of Object.entries(meta)) {
    if (!META_KEY_ALLOWLIST.has(key)) {
      continue;
    }
    if (typeof value === "number" || typeof value === "boolean") {
      clean[key] = value;
    } else if (typeof value === "string") {
      // Tones/instructions/sources are short enums; cap length defensively.
      clean[key] = value.slice(0, 40);
    }
  }

  return Object.keys(clean).length ? clean : undefined;
}

export class AnalyticsStore {
  private read(): AnalyticsFile {
    try {
      const target = filePath();
      if (!fs.existsSync(target)) {
        return emptyFile();
      }
      const parsed = JSON.parse(fs.readFileSync(target, "utf8")) as Partial<AnalyticsFile>;
      return {
        since: parsed.since || new Date().toISOString(),
        totals: parsed.totals || {},
        recent: Array.isArray(parsed.recent) ? parsed.recent : []
      };
    } catch {
      return emptyFile();
    }
  }

  private write(data: AnalyticsFile) {
    try {
      fs.mkdirSync(app.getPath("userData"), { recursive: true });
      fs.writeFileSync(filePath(), JSON.stringify(data, null, 2), "utf8");
    } catch (error) {
      logger.warn(`[kibo-analytics] write failed: ${(error as Error).message}`);
    }
  }

  // No-op unless enabled. Returns silently so callers can record unconditionally.
  record(enabled: boolean, name: AnalyticsEventName, meta?: AnalyticsMeta) {
    if (!enabled) {
      return;
    }

    const data = this.read();
    data.totals[name] = (data.totals[name] || 0) + 1;
    data.recent = [...data.recent, { name, at: new Date().toISOString(), meta: sanitizeMeta(meta) }].slice(-MAX_RECENT);
    this.write(data);
    logger.debug(`[kibo-analytics] event=${name}`);
  }

  snapshot(enabled: boolean): AnalyticsSnapshot {
    const data = this.read();
    const totals = data.totals;
    const accepted = totals.reply_accepted || 0;
    const rejected = totals.reply_rejected || 0;
    const feedbackTotal = accepted + rejected;

    return {
      enabled,
      since: data.since,
      totals,
      funnel: {
        captured: totals.capture_text || 0,
        generated: totals.generate_succeeded || 0,
        inserted: (totals.reply_copied || 0) + (totals.reply_pasted || 0)
      },
      acceptanceRate: feedbackTotal ? Math.round((accepted / feedbackTotal) * 100) : null,
      recent: [...data.recent].reverse().slice(0, 20)
    };
  }

  clear() {
    this.write(emptyFile());
  }
}
