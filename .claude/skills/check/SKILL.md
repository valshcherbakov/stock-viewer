---
name: check
description: Run the repo's tests and production build and report failures. Use before committing, before opening a PR, or when asked to verify a change.
allowed-tools: Bash(npm test), Bash(npm test *), Bash(npm run build), Bash(npx vitest *)
---

# Check

1. Run `npm test`. If tests fail, show the failing test names and the assertion output, fix the cause (never skip or weaken a test), and re-run only the failing file with `npx vitest run <file>` until it passes.
2. Run `npm run build`. Report any error with the file and line.
3. If the change touched `server/`, confirm every new provider call goes through the cache and rate limiter in `server/api.js` (see CLAUDE.md "Market data rules").
4. Finish with one line: tests passed/failed (count) and build passed/failed.
