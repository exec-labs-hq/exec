---
name: add-harness
description: Procedure for integrating a new vendor coding harness or model adapter into the Exec Harness Host.
---

# Skill: Add Coding Harness Adapter

Use when adding support for a new vendor coding harness or model provider.

## Harness Host Architecture

The Harness Host in `packages/core/src/harness-host/` and `apps/desktop/src-tauri/src/harness_host/` manages the interface to external agents.

### 1. Implement the Harness Pack
Create a new pack directory in `packages/core/src/harness-host/packs/<vendor_name>/`:
- `adapter.ts`: Implements the adapter interface handling process lifecycle, prompt submission, and stream normalization.
- `capabilities.ts`: Declares vendor features (e.g. streaming, tool calling, file edits).
- `protocol.ts`: Defines harness ID constants and adapter version.
- `settings.ts`: Handles CLI executable discovery on PATH and version parsing.
- `index.ts`: Barrel export for the pack.

### 2. Stream Normalized Events
Ensure your adapter normalizes incoming vendor events into canonical Exec events:
- `text_delta`: Incremental model response text.
- `tool_call`: Tool invocation with parameters and call ID.
- `turn_finished`: Turn completion with token usage metadata.

### 3. Register the Harness
- Register in Core pack registry: `packages/core/src/harness-host/packs/`
- Register in Desktop UI catalog: `apps/desktop/ui/features/settings/agents/model/catalog.ts` and `apps/desktop/ui/platform/tauri/harness/catalog.ts`
- Register in Host domain catalog: `apps/desktop/src-tauri/crates/exec-domain/src/agent_sessions/catalog.rs`

### 4. Verification
1. Add pack unit test in `packages/core/test/`:
   ```bash
   npm --prefix packages/core test
   ```
2. Verify TypeScript types:
   ```bash
   npm --prefix packages/core run typecheck
   npm --prefix apps/desktop run typecheck
   ```
