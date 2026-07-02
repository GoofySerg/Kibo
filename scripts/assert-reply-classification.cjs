// Unit checks for the reply-response classifier (electron/replyClassification.ts).
// Runs against the compiled CommonJS output, so build the electron sources first
// (npm run build, or tsc -p tsconfig.electron.json). No Electron, network, or API
// key required — this exercises only the pure parsing/classification logic that
// decides whether the model's output is "not a message conversation".

const path = require("node:path");

const modulePath = path.join(__dirname, "..", "dist-electron", "replyClassification.js");

let mod;
try {
  mod = require(modulePath);
} catch (error) {
  console.error(`FAIL: could not load ${modulePath}. Build the electron sources first (npm run build).`);
  console.error(String(error && error.message ? error.message : error));
  process.exit(1);
}

const { classifyReplyResponse, NOT_CONVERSATION_MESSAGE, NO_TEXT_MESSAGE } = mod;

let failures = 0;

function check(condition, message) {
  if (!condition) {
    console.error(`FAIL: ${message}`);
    failures += 1;
  }
}

// User-facing wording must match exactly what the task specified.
check(
  NOT_CONVERSATION_MESSAGE ===
    "This doesn't look like a message conversation. Please upload or paste a screenshot of messages.",
  "NOT_CONVERSATION_MESSAGE wording drifted from the required copy"
);
check(NO_TEXT_MESSAGE === "No text was captured.", "NO_TEXT_MESSAGE wording drifted from the required copy");

// 1. A clear conversation with three replies is accepted.
const conversation = classifyReplyResponse(
  '{"isConversation": true, "replies": ["Sounds good, I am in.", "Yeah let us do that.", "Works for me, see you then."]}'
);
check(conversation.notConversation === false, "clear conversation was wrongly flagged as not-a-conversation");
check(conversation.replies.length === 3, "clear conversation did not yield 3 replies");

// 2. Text the model says is clearly not a conversation is rejected (no replies).
const notConversation = classifyReplyResponse('{"isConversation": false, "replies": []}');
check(notConversation.notConversation === true, "explicit non-conversation was not flagged");
check(notConversation.replies.length === 0, "non-conversation should carry no replies");

// 3. String "false" is honored (some models stringify booleans).
const stringFalse = classifyReplyResponse('{"isConversation": "false", "replies": []}');
check(stringFalse.notConversation === true, 'string "false" flag was not treated as not-a-conversation');

// 4. Missing flag but replies present -> treat as a conversation (non-blocking default).
const noFlag = classifyReplyResponse(
  '{"replies": ["A reply that is long enough.", "Another usable reply here.", "A third workable reply."]}'
);
check(noFlag.notConversation === false, "response without a flag should default to conversation");
check(noFlag.replies.length === 3, "response without a flag should still surface replies");

// 5. Ambiguous-but-plausible: a single clarification question is NOT rejected.
const ambiguous = classifyReplyResponse(
  '{"isConversation": true, "replies": ["Who is this message from and what do you want to say back?"]}'
);
check(ambiguous.notConversation === false, "ambiguous conversation was over-rejected");
check(ambiguous.replies.length === 1, "ambiguous clarification reply was dropped");

// 6. Code-fenced JSON is still parsed.
const fenced = classifyReplyResponse(
  '```json\n{"isConversation": false, "replies": []}\n```'
);
check(fenced.notConversation === true, "code-fenced non-conversation JSON was not parsed");

// 7. Plain-text (non-JSON) output falls back to line parsing and is not rejected.
const plain = classifyReplyResponse(
  "Sure, that sounds great to me!\nI can make it work for tonight.\nLet me check and confirm shortly."
);
check(plain.notConversation === false, "plain-text output should not be flagged as not-a-conversation");
check(plain.replies.length === 3, "plain-text output should parse 3 candidate replies");

if (failures > 0) {
  console.error(`Reply-classification assertions failed: ${failures} check(s).`);
  process.exit(1);
}

console.log("Reply-classification assertions passed.");
