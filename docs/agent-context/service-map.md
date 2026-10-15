# System Service Map

Topology of all services and packages in the Exec repository.

```text
                                Exec System
                                     │
      ┌──────────────────────────────┼──────────────────────────────┐
      ▼                              ▼                              ▼
Desktop App                    Cloud Gateway                  Native Engines
(apps/desktop)                 (services/api)                 (packages/...)
      │                              │                              │
      ├─ React 19 Frontend           ├─ Go HTTP/WS Gateway          ├─ packages/engine (exec-audiod)
      │  (ui/)                       ├─ Postgres Database           ├─ packages/core (shared TS/harness)
      │                              │                              └─ packages/studio (Canvas engine/host)
      ├─ Tauri v2 Shell              ├─ Auth / Entitlements
      │  (src-tauri/)                └─ Harness Relays
      └─ Supervised Hosts
         (harness_host, voice_input, exec-memoryd, studio host)
```

## Subsystem Catalog

| Subsystem | Directory | Language / Runtime | Primary Responsibility | Local Instructions |
| :--- | :--- | :--- | :--- | :--- |
| **Desktop App** | `apps/desktop` | TypeScript (React 19) + Rust (Tauri v2) | User-facing desktop console, PTY terminal, window management, local SQLite ledger | [`apps/desktop/AGENTS.md`](../../apps/desktop/AGENTS.md) |
| **Core Library** | `packages/core` | TypeScript / Node.js | Harness protocol adapters, JSON-RPC codecs, shared models | [`packages/core/AGENTS.md`](../../packages/core/AGENTS.md) |
| **Memory child** | `apps/desktop/src-tauri/crates/exec-memoryd` | Rust | Authoritative personal/project notes, recovery and runtime tables in `exec.db` | [`Memory architecture`](../architecture/memory.md) |
| **Studio (Canvas engine + host)** | `packages/studio` | TypeScript / Node.js (forked OpenPencil engine, Yjs sync, headless host) | Canvas document authority, per-actor undo, canonical saved projects in `canvases/<slug>/` with image history in `.exec/design/<slug>/generations/` and machine-only state in `.exec/design/<slug>/local/`, private drafts in `<exec>/drafts/<repository>/<thread>/canvases/<slug>/`, headless screenshots and `canvas_*` tools; Rust supervises the host and validates project, account and MCP authority in `apps/desktop/src-tauri/src/studio`; React renders a CanvasKit replica | [`UPSTREAM.md`](../../packages/studio/UPSTREAM.md), [`Canvas contracts`](../../planning/technical-prds/2026-10-06-exec-canvas/contracts.md) |
| **Audio Engine** | `packages/engine` | Rust (`exec-audiod`) | Low-latency audio capture, streaming processing, voice detection | [`packages/engine/AGENTS.md`](../../packages/engine/AGENTS.md) |
| **API Gateway** | `services/api` | Go | Multi-tenant auth, organization gating, telemetry aggregation, Canvas image catalog and generation through OpenRouter (`internal/media`) | [`services/api/AGENTS.md`](../../services/api/AGENTS.md) |
