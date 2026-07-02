// Pure helpers for interpreting the model's reply-generation response. Kept free
// of any Electron imports so the logic can be unit-tested in plain Node (see
// scripts/assert-reply-classification.cjs) and reused by the main process.

// Shown when the model decides the captured/pasted text is clearly NOT a message
// conversation. This is the only place the wording lives so UI and prompt stay in
// sync.
export const NOT_CONVERSATION_MESSAGE =
  "This doesn't look like a message conversation. Please upload or paste a screenshot of messages.";

// Shown when there was nothing to work with at all.
export const NO_TEXT_MESSAGE = "No text was captured.";

export type ReplyClassification = {
  notConversation: boolean;
  replies: string[];
};

// Tolerant JSON-object extraction: the model may wrap JSON in code fences or prose.
export function parseJsonObject(text: string): Record<string, unknown> | null {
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

// Plain-text fallback used only when the model did not return parseable JSON: take
// the longer lines as candidate replies.
export function parseReplyLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/^[-*\d.)\s"]+/, "").replace(/"$/, "").trim())
    .filter((line) => line.length > 20)
    .slice(0, 3);
}

// Only an explicit, unambiguous negative flag counts as "not a conversation". A
// missing or truthy flag is treated as a conversation so we never over-reject
// short, messy, or ambiguous input.
function isNotConversationFlag(value: unknown): boolean {
  if (value === false) {
    return true;
  }

  if (typeof value === "string") {
    return /^(false|no)$/i.test(value.trim());
  }

  return false;
}

// Interpret the model's response into { notConversation, replies }. The model is
// asked to return {"isConversation": boolean, "replies": [...]}. When the flag is
// explicitly false we report notConversation so the caller can show
// NOT_CONVERSATION_MESSAGE instead of fabricating replies.
export function classifyReplyResponse(text: string): ReplyClassification {
  const parsed = parseJsonObject(text);

  if (parsed) {
    const replies = Array.isArray(parsed.replies)
      ? parsed.replies.map((reply) => String(reply).trim()).filter(Boolean).slice(0, 3)
      : [];

    if (typeof parsed.isConversation !== "undefined") {
      return { notConversation: isNotConversationFlag(parsed.isConversation), replies };
    }

    if (replies.length) {
      return { notConversation: false, replies };
    }
  }

  return { notConversation: false, replies: parseReplyLines(text) };
}
