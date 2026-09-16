---
name: contract-change
description: Procedure for proposing, modifying, and verifying interface contracts (IPC, JSON-RPC, REST, NDJSON).
---

# Skill: Contract Change

Use when updating or adding an interface contract between frontend and backend, or between hosts and background daemons.

## Supported Contracts

1. **Tauri IPC:** `apps/desktop/ui/platform/tauri/` $\leftrightarrow$ `apps/desktop/src-tauri/src/` (see `docs/contracts/ipc.md`)
2. **Wire Protocol Schemas:**
   - Harness Host: `packages/core/src/harness-host/protocol.schema.json`
   - Voice Input: `packages/core/src/voice-input/protocol.schema.json`
   - Exec Protocol: `packages/core/src/exec-protocol/protocol.schema.json`
3. **Cloud API REST/WS:** `services/api/` (see `docs/contracts/api.md`)

## Invariants

- Never introduce backward-incompatible changes without a version migration strategy.
- When wire contract TypeScript source files change (`src/**/protocol.ts`):
  ```bash
  npm --prefix packages/core run protocol
  npm --prefix packages/core run protocol:check
  ```
- All IPC calls must be bounded by `invokeFinite()` (45s watchdog timer).
