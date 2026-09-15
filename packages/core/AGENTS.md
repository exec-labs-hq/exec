# Core TypeScript Subsystem (Harness Host & Voice Input Host)

Local instructions for agents working within `packages/core/`.

## Architecture & Responsibilities

- `packages/core/` houses the TypeScript brain:
  - **Harness Host:** Vendor coding harness adapters (Claude Code, Codex, Pi, OpenCode), NDJSON transport, slash command dispatching, and model discovery.
  - **Voice Input Host:** Microphone capture coordination, realtime streaming, final transcription delivery, and memory daemon integration.
- This package never accesses Tauri APIs or executes direct SQLite queries. Persistence is mediated by host protocols and IPC events.

## Modularity & File Size

- Strictly adhere to `.agent/rules/modularity.md`.
- Target file length is **< 300 lines**.
- Pack adapters (under `src/harness-host/packs/`) must be isolated, self-contained, and implement standard host interfaces.
- Avoid expanding `host.ts` into a god-object; extract protocol handlers, session trackers, and lifecycle supervisors.

## Protocol Schema Synchronization

Whenever `protocol.schema.json` is modified, you must regenerate and verify the schemas:

```bash
npm --prefix packages/core run protocol
npm --prefix packages/core run protocol:check
```

## Local Verification Gates

```bash
npm --prefix packages/core run typecheck
npm --prefix packages/core run lint
npm --prefix packages/core run protocol:check
npm --prefix packages/core test
```
