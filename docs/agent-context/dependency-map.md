# Dependency & Blast Radius Map

Flow of dependencies across layers and packages. Use this map to trace cross-service blast radius.

## Layered Flow

```text
React UI (apps/desktop/ui)
   │
   ▼
Tauri IPC (apps/desktop/src-tauri)
   │
   ├─► Core Protocols (packages/core)
   │      │
   │      ▼
   │   Harness Host & External Coding Engines
   │
   ├─► Audio Engine (packages/engine - exec-audiod)
   ├─► Memory Engine (packages/memory - execm)
   │
   ▼
Cloud API (services/api)
   │
   ▼
PostgreSQL / Clerk Auth
```

## Common Cross-Cutting Changes & Blast Radius

| Change Area | Affected Subsystems | Contracts to Check | Verification Commands |
| :--- | :--- | :--- | :--- |
| **Voice / Transcription** | `apps/desktop/ui/features/voice`, `apps/desktop/src-tauri/src/voice_input`, `packages/engine` | `docs/contracts/ipc.md`, `docs/contracts/events.md` | `npm --prefix apps/desktop test && cd packages/engine && cargo test` |
| **Harness Protocol / Events** | `apps/desktop/ui/features/conversations`, `apps/desktop/src-tauri/src/harness_host`, `packages/core` | `packages/core/src/sidecar/protocol.schema.json`, `docs/contracts/events.md` | `npm --prefix packages/core run protocol:check && npm --prefix apps/desktop test` |
| **Auth & Organizations** | `apps/desktop/ui/organization`, `apps/desktop/ui/platform/clerk`, `services/api` | `docs/contracts/api.md` | `npm --prefix apps/desktop test && cd services/api && go test ./...` |
| **Memory / Embeddings** | `apps/desktop/ui/features/memory`, `apps/desktop/src-tauri/src/store.rs`, `packages/memory` | `docs/contracts/ipc.md` | `cd packages/memory && cargo test && npm --prefix apps/desktop test` |
