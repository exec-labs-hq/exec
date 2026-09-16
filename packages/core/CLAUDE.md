# Core TypeScript Subsystem (Harness Host & Voice Input Host)

@AGENTS.md

## Claude Code Quick Verification

When working on Core TypeScript or coding-harness adapters:

```bash
# Typecheck & lint
npm --prefix packages/core run typecheck
npm --prefix packages/core run lint

# Protocol schema validation
npm --prefix packages/core run protocol:check

# Unit tests
npm --prefix packages/core test
```

## Folder Routing & File Creation Guide

- **New Coding Adapter:** `src/harness-host/packs/<vendor_name>/` (<250L, implements `HarnessAdapter`).
- **Transport Codec:** `src/harness-host/transport/` (JSON-RPC, ACP, NDJSON).
- **Voice Capture Logic:** `src/voice-input/` (prompt, session, tokens).
- **Unit & Pack Tests:** `test/<name>.test.ts` (runs via `npm test`).

## Key Rules for Claude Code
- Keep files <300 lines. Avoid bloating `host.ts`; extract protocol adapters and session supervisors.
- If `protocol.schema.json` changes, immediately run `npm --prefix packages/core run protocol`.
- Memory daemon cancellation uses `Control::Cancel` frame, not immediate `SIGKILL`.
