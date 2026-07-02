# Kibo

Kibo is a small 3D AI companion that lives on your desktop and helps with
messages, questions, and tiny moments of judgement.

## Electron Desktop App

The Electron version is the main app. It uses React, TypeScript, and Three.js.

## Requirements

- Windows
- [Node.js 20+](https://nodejs.org/) installed and on your `PATH`

Then install dependencies once:

```bash
npm ci
```

Easiest normal launch:

```bash
Kibo.bat
```

This starts Kibo without keeping a terminal open. It only builds first if the
built app files are missing.

Debug/development launch:

```bash
run-electron.bat
```

This typechecks, builds, and keeps the terminal attached while Kibo runs.

This builds and starts Kibo. Kibo sits in the corner as just the character.
Double-click him to open the reply panel. Press `Ctrl+Shift+B` to open the panel
from the keyboard. In a chat app, select the relevant conversation text and
press `Ctrl+Shift+Space` to capture it for the reply assistant.

To verify the project before running:

```bash
verify-kibo.bat
```

That runs TypeScript checks, the production build, production dependency audit,
an Electron smoke test, and pixel/DOM assertions for compact and expanded
Kibo.

## OpenAI

Kibo works in offline fallback mode without an API key. Add an OpenAI API key
inside Kibo's Settings tab to use the OpenAI Responses API and screen vision.
The default model is `gpt-5-mini`.

OpenAI API calls cost money and are billed by token usage. Kibo limits response
lengths, stores memory locally, and uses offline fallback when no key is saved.
Screen analysis only runs when you press Analyze screen, and uses high-detail
image input so small chat text is easier to verify.

For conversations that do not fit on screen, copy or paste the full relevant
thread into Kibo's context box before generating replies. Kibo normalizes common
chat transcript shapes from messaging apps, including timestamped exports,
`Name: message` logs, `Name - message` logs, and multi-line pasted messages.
If the transcript is very long, it keeps recent messages verbatim and condenses
older lines so the reply has context without wasting as many tokens.
Use **Parse pasted chat** to verify how Kibo understood the copied transcript
before generating replies. Reply generation also runs the same parser
automatically, so pasted context is normalized even if you skip the button.

## API Key Safety

- The key is handled only in Electron's main process.
- The renderer never receives the saved key back.
- Requests use `store: false`.
- If OS encryption is available, Kibo stores the key with Electron
  `safeStorage`.
- If OS encryption is unavailable, Kibo keeps the key for the current session
  only instead of writing it to disk.

Without a key, Kibo cannot truly read the screen or use OpenAI. It can still
use selected text, clipboard text, local memory, and rule-based reply templates.
That is useful for common cases, but it is not as context-aware or nuanced as
API mode.

## Character Direction

Kibo is an original tiny white desktop companion with soft, cosmic, floating
creature energy. It is intentionally not a direct clone of any existing
copyrighted character.

The main Electron app launches Kibo.

