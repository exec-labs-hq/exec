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
      │  (ui/)                       ├─ Postgres Database           └─ packages/core (shared TS/harness)
      ├─ Tauri v2 Shell              ├─ Auth / Entitlements
      │  (src-tauri/)                └─ Harness Relays
      └─ Supervised Hosts
         (harness_host, voice_input, exec-memoryd)
```

## Subsystem Catalog

| Subsystem | Directory | Language / Runtime | Primary Responsibility | Local Instructions |
| :--- | :--- | :--- | :--- | :--- |
| **Desktop App** | `apps/desktop` | TypeScript (React 19) + Rust (Tauri v2) | User-facing desktop console, PTY terminal, window management, local SQLite ledger | [`apps/desktop/AGENTS.md`](../../apps/desktop/AGENTS.md) |
| **Core Library** | `packages/core` | TypeScript / Node.js | Harness protocol adapters, JSON-RPC codecs, shared models | [`packages/core/AGENTS.md`](../../packages/core/AGENTS.md) |
| **Memory child** | `apps/desktop/src-tauri/crates/exec-memoryd` | Rust | Authoritative personal/project notes, recovery and runtime tables in `exec.db` | [`Memory architecture`](../architecture/memory.md) |
| **Audio Engine** | `packages/engine` | Rust (`exec-audiod`) | Low-latency audio capture, streaming processing, voice detection | [`packages/engine/AGENTS.md`](../../packages/engine/AGENTS.md) |
| **API Gateway** | `services/api` | Go | Multi-tenant auth, organization gating, telemetry aggregation | [`services/api/AGENTS.md`](../../services/api/AGENTS.md) |
