---
name: add-harness
description: Procedure for integrating a new vendor coding harness or model adapter into the Exec Harness Host.
---

# Skill: Add Coding Harness Adapter

Use when adding support for a new coding harness or vendor model provider.

## Harness Host Architecture

The Harness Host in `apps/desktop/src-tauri/src/harness_host/` and `packages/core/src/harness/` manages the interface to external agents.

1. **Protocol Adapter:**
   Implement vendor-specific message serialization in `packages/core/src/harness/adapters/`.
2. **Normalized Turn Events:**
   Emit standard `text_delta`, `tool_call`, and `turn_finished` events into the harness ledger.
3. **Registration:**
   Register the new harness in `ui/features/agents/model/catalog.ts` and `src-tauri/src/harness_host/catalog.rs`.
4. **Integration Test:**
   Add a fixture test in `apps/desktop/src-tauri/src/integration_tests/` verifying start, turn streaming, and stop lifecycles.
