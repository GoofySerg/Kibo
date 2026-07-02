# CLAUDE.md

Project-level instructions for Claude Code. This file is loaded automatically at
the start of every session in this repo. Add your rules below.

## Project

Kibo — a Windows Electron AI companion (a small 3D character that drafts message
replies). Renderer is React + Three.js (`src/`); main/preload are Electron (`electron/`).

## Commands

- Build: `npm run build`
- Type check: `npm run typecheck`
- Run app: `npm start`

## Rules

This project follows the ECC rule sets. They are imported below from the ECC
plugin marketplace clone (no copy needed). Common defaults first; language- and
framework-specific rules override them where they conflict.

### Common (language-agnostic)
@C:/Users/sergp/.claude/plugins/marketplaces/ecc/rules/common/coding-style.md
@C:/Users/sergp/.claude/plugins/marketplaces/ecc/rules/common/git-workflow.md
@C:/Users/sergp/.claude/plugins/marketplaces/ecc/rules/common/testing.md
@C:/Users/sergp/.claude/plugins/marketplaces/ecc/rules/common/performance.md
@C:/Users/sergp/.claude/plugins/marketplaces/ecc/rules/common/patterns.md
@C:/Users/sergp/.claude/plugins/marketplaces/ecc/rules/common/security.md

### TypeScript
@C:/Users/sergp/.claude/plugins/marketplaces/ecc/rules/typescript/coding-style.md
@C:/Users/sergp/.claude/plugins/marketplaces/ecc/rules/typescript/patterns.md
@C:/Users/sergp/.claude/plugins/marketplaces/ecc/rules/typescript/testing.md
@C:/Users/sergp/.claude/plugins/marketplaces/ecc/rules/typescript/security.md

### React
@C:/Users/sergp/.claude/plugins/marketplaces/ecc/rules/react/coding-style.md
@C:/Users/sergp/.claude/plugins/marketplaces/ecc/rules/react/patterns.md
@C:/Users/sergp/.claude/plugins/marketplaces/ecc/rules/react/testing.md
@C:/Users/sergp/.claude/plugins/marketplaces/ecc/rules/react/security.md

### Project-specific overrides
<!-- Add your own rules here; these take precedence over the imports above. Examples:
- Always run `npm run typecheck` before declaring a change done.
- Use local OCR + clipboard, never send screenshots to a vision API.
- Keep main-process and renderer code strictly separated.
-->

## Notes

<!-- Anything else Claude should know about how you like to work. -->
> Note: the `@`-imported paths point into the ECC plugin marketplace clone. If
> ECC is reinstalled/moved, update these paths (or copy the dirs into
> `.claude/rules/ecc/` and point the imports there instead).
