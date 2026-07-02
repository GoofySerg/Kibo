const fs = require("node:fs");
const path = require("node:path");

const filePath = path.join(__dirname, "..", "artifacts", "kibo-smoke.json");
const smoke = JSON.parse(fs.readFileSync(filePath, "utf8"));

function assert(condition, message) {
  if (!condition) {
    console.error(`FAIL: ${message}`);
    process.exit(1);
  }
}

assert(smoke.compactStats?.visiblePixels > 10000, "compact Kibo rendered too few visible pixels");
assert(smoke.compactStats?.colorPixels > 10000, "compact Kibo rendered too few color pixels");
assert(smoke.expandedStats?.visiblePixels > 500000, "expanded Kibo rendered too few visible pixels");
assert(smoke.expandedStats?.colorPixels > 500000, "expanded Kibo rendered too few color pixels");
assert(smoke.domState?.rootChildren === 1, "React root did not mount");
assert(smoke.domState?.canvasCount >= 1, "Three.js canvas was not found");
assert(String(smoke.domState?.bodyText || "").includes("Capture Text"), "reply panel text was not found");
assert(Array.isArray(smoke.domState?.conversationFixtures), "conversation fixtures missing");
assert(smoke.domState.conversationFixtures.length === 5, "conversation fixture count changed unexpectedly");
for (const [index, fixture] of smoke.domState.conversationFixtures.entries()) {
  assert(fixture.parsed === true, `conversation fixture ${index + 1} was not detected`);
  assert(fixture.messageCount >= 3, `conversation fixture ${index + 1} detected too few messages`);
  assert(String(fixture.normalizedContext || "").includes("[Parsed chat transcript:"), `conversation fixture ${index + 1} was not normalized`);
  assert(fixture.validation?.status === "likely", `conversation fixture ${index + 1} was not marked likely`);
}

const validation = smoke.domState?.validationFixtures;
assert(validation?.obviousChat?.validation?.status === "likely", "obvious chat was not marked likely");
assert(validation?.ambiguousText?.validation?.status === "uncertain", "ambiguous text was not marked uncertain");
assert(validation?.nonMessageText?.validation?.status === "invalid", "non-message text was not blocked");
assert(validation?.paragraphMessage?.validation?.status === "likely", "paragraph message was filtered out");
assert(validation?.multilineParagraphMessage?.validation?.status === "likely", "multi-line paragraph message was filtered out");
assert(validation?.longParagraphMessage?.validation?.status === "likely", "long paragraph message was filtered out");
assert(validation?.oneWordOk?.validation?.status === "likely", "one-word ok message was filtered out");
assert(validation?.oneWordLmao?.validation?.status === "likely", "one-word lmao message was filtered out");
assert(validation?.timestampNearby?.validation?.status !== "invalid", "message with nearby timestamps was filtered out");
assert(validation?.usernameWithMessage?.validation?.status !== "invalid", "message with username nearby was filtered out");
assert(validation?.lineBreakMessage?.validation?.status === "likely", "line-break message was filtered out");
assert(validation?.linkMessage?.validation?.status === "likely", "message containing a link was filtered out");
assert(validation?.whatsappOcr?.validation?.status === "likely", "WhatsApp-style OCR message block was filtered out");
assert(validation?.discordOcr?.validation?.status === "likely", "Discord-style OCR message block was filtered out");
assert(validation?.uiOnlyPromptBlock?.validation?.status === "invalid", "UI-only prompt block was not blocked");

const apiValidation = smoke.domState?.apiValidationFixtures;
assert(apiValidation?.likely?.status === "likely", "API preflight likely response was not parsed");
assert(apiValidation?.invalid?.status === "invalid", "API preflight invalid response was not parsed");
assert(
  apiValidation?.invalid?.message === "This does not look like a conversation. Paste or screenshot messages to generate a reply.",
  "API preflight invalid response did not keep the user-facing block message"
);
assert(apiValidation?.unreadableFallback?.status === "uncertain", "Unreadable API preflight response did not fall back to confirmable uncertain");

const lastFixture = smoke.domState.conversationFixtures[4];
assert(smoke.domState.reparsedFixture?.parsed === true, "normalized transcript was not detected");
assert(smoke.domState.reparsedFixture?.messageCount === lastFixture.messageCount, "normalized transcript detection was not idempotent");
assert(
  !String(smoke.domState.reparsedFixture?.participants || "").includes("Parsed chat transcript"),
  "normalized transcript headers became fake participants"
);
// Explicit "learn a texting style" import: pasted conversation -> structured -> analysed.
const learn = smoke.domState?.learnFixture;
assert(learn && learn.ok === true, "learn-from-examples did not succeed");
assert(learn.profile && typeof learn.profile.contactId === "string", "learned profile missing");
assert(learn.profile.source === "examples", "learned profile was not marked as example-sourced");
assert(
  Array.isArray(learn.profile.successfulExamples) && learn.profile.successfulExamples.length >= 1,
  "learned profile captured no example replies"
);
assert(learn.summary && learn.summary.yourMessages >= 1, "learn import did not detect the user's own messages");
assert(learn.summary.theirMessages >= 1, "learn import did not detect the contact's messages");

// Accessibility-first context pipeline (helper absent in CI → graceful fallback).
const contextSettings = smoke.domState?.contextSettings;
assert(
  Array.isArray(contextSettings?.whitelist) && contextSettings.whitelist.length > 0,
  "context settings whitelist missing or empty"
);
assert(typeof contextSettings?.allowUpload === "boolean", "context settings allowUpload missing");

assert(Array.isArray(smoke.rendererDiagnostics), "renderer diagnostics missing");
assert(smoke.rendererDiagnostics.length === 0, `renderer diagnostics present: ${smoke.rendererDiagnostics.join("; ")}`);

console.log("Smoke assertions passed.");
