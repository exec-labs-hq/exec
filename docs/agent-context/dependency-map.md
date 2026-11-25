# Dependency & Blast Radius Map

Flow of dependencies across layers and packages. Use this map to trace cross-service blast radius.

## Layered Flow

```text
React UI (apps/desktop/ui)
   │
   ├─► Editor Library (packages/editor - alias "exec-video")
   │
   ├─► Studio Browser Packages (packages/studio)
   │
   ▼
Tauri IPC (apps/desktop/src-tauri)
   │
   ├─► Studio Host (packages/studio/packages/host) ──► Editor Library (packages/editor - alias "exec-video")
   │
   ├─► Media Helper (apps/desktop/native/exec-media - exec-media.app)
   │
   ├─► Core Protocols (packages/core)
   │      │
   │      ▼
   │   Harness Host & External Coding Engines
   │
   ├─► Audio Engine (packages/engine - exec-audiod)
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
| **Harness Protocol / Events** | `apps/desktop/ui/features/conversations`, `apps/desktop/src-tauri/src/harness_host`, `packages/core` | `packages/core/src/harness-host/protocol.schema.json`, `docs/contracts/events.md` | `npm --prefix packages/core run protocol:check && npm --prefix apps/desktop test` |
| **Agent tools (MCP)** | `apps/desktop/src-tauri/crates/exec-mcp*`, `crates/exec-daemon/src/mcp`, `crates/exec-domain/src/mcp_registration.rs`, `src/browser/mcp`, `packages/core/src/harness-host/mcp` | `docs/contracts/mcp.md` | `cd apps/desktop/src-tauri && cargo test -p exec-mcp-protocol -p exec-mcp-hub -p exec-mcp -p exec-daemon && npm --prefix packages/core test` |
| **Memory notes/runtime** | `exec-memoryd`, `exec-memory-protocol`, `exec-daemon/src/memory`, `exec-domain/src/orchestration/skills`, Memory UI | [`Memory architecture`](../architecture/memory.md), `packages/core/src/exec-protocol/protocol.schema.json` | `cd apps/desktop/src-tauri && cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings`; Core and Desktop TypeScript/UI gates |
| **Auth & Organizations** | `apps/desktop/ui/organization`, `apps/desktop/ui/platform/clerk`, `services/api` | `docs/contracts/api.md` | `npm --prefix apps/desktop test && cd services/api && go test ./...` |
| **Editor / Video & Media** | `packages/editor` (`exec-video` alias), `packages/studio/packages/host`, `apps/desktop/ui/features/studio/timeline`, `apps/desktop/src-tauri/src/studio/video`, `apps/desktop/native/exec-media`, `services/api/internal/media` | `docs/contracts/ipc.md`, `docs/contracts/mcp.md`, `docs/architecture/footprint.md` | `bash scripts/agents/agent-verify --only video-typecheck,video-lint,video-vendor,video-test,media-swift-test,studio-typecheck,studio-test,desktop-typecheck,desktop-ui,tauri-test` |
