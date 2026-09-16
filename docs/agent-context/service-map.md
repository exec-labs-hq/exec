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
      │  (ui/)                       ├─ Postgres Database           ├─ packages/memory (execm)
      ├─ Tauri v2 Shell              ├─ Auth / Entitlements         └─ packages/core (shared TS/harness)
      │  (src-tauri/)                └─ Harness Relays
      └─ Supervised Hosts
         (harness_host, voice_input)
```

## Subsystem Catalog

| Subsystem | Directory | Language / Runtime | Primary Responsibility | Local Instructions |
| :--- | :--- | :--- | :--- | :--- |
| **Desktop App** | `apps/desktop` | TypeScript (React 19) + Rust (Tauri v2) | User-facing desktop console, PTY terminal, window management, local SQLite ledger | [`apps/desktop/AGENTS.md`](../../apps/desktop/AGENTS.md) |
| **Core Library** | `packages/core` | TypeScript / Node.js | Harness protocol adapters, JSON-RPC codecs, shared models | [`packages/core/AGENTS.md`](../../packages/core/AGENTS.md) |
| **Audio Engine** | `packages/engine` | Rust (`exec-audiod`) | Low-latency audio capture, streaming processing, voice detection | [`packages/engine/AGENTS.md`](../../packages/engine/AGENTS.md) |
| **Memory Engine** | `packages/memory` | Rust (`execm`) | Vector search, local embeddings, SQLite semantic index | [`packages/memory/AGENTS.md`](../../packages/memory/AGENTS.md) |
| **API Gateway** | `services/api` | Go | Multi-tenant auth, organization gating, telemetry aggregation | [`services/api/AGENTS.md`](../../services/api/AGENTS.md) |
