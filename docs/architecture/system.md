# Exec Architecture & System Boundaries

Exec is an AI-first native desktop execution environment designed for developers. It bridges external coding harnesses, a low-latency native audio engine, an embedding memory system, and an authenticated API gateway.

---

## High-Level System Architecture

```text
┌───────────────────────────────────────────────────────────┐
│                       Exec Console                        │
│             (React 18 + TypeScript + Astryx UI)           │
└─────────────────────────────┬─────────────────────────────┘
                              │ Tauri IPC (Commands & Typed Events)
┌─────────────────────────────▼─────────────────────────────┐
│                    Desktop Tauri Host                     │
│                  (Rust Desktop Shell)                     │
│  - Window management & native menus                       │
│  - Keychain secrets & OS accessibility                    │
│  - Process supervision & lifecycle                        │
└───────┬─────────────────────┬─────────────────────┬───────┘
        │ Unix Domain Socket  │ Child Pipe (IPC)    │ HTTP/gRPC
┌───────▼───────┐     ┌───────▼───────┐     ┌───────▼───────┐
│  exec-audiod  │     │   Harness     │     │   exec-api    │
│ (Rust Engine) │     │    Host       │     │ (Go Gateway)  │
│ Audio & AEC   │     │ (Node / Core) │     │ Postgres & DB │
└───────────────┘     └───────┬───────┘     └───────────────┘
                              │
                      ┌───────▼───────┐
                      │     execm     │
                      │(Memory Engine)│
                      │  FastEmbed    │
                      └───────────────┘
```

---

## Subsystem Boundaries

### 1. Frontend: Exec Console (`apps/desktop/ui`)
- **Technology:** React 18, Vite, Astryx Design System tokens, Lucide icons.
- **Role:** Pure presentation and interaction layer. Does not make direct OS or database calls. Communicates exclusively via typed IPC commands and events with the Tauri shell.
- **Security Invariant:** Never accesses local file paths directly; never opens direct raw sockets to untrusted external hosts without user consent.

### 2. Desktop Shell: Tauri Host (`apps/desktop/src-tauri`)
- **Technology:** Rust 2021, Tauri v2.
- **Role:** The primary security trust boundary on macOS.
- **Crates:**
  - `exec-domain`: Core business domain models, SQLite ledger, transaction history, and event bus.
  - `exec-daemon`: Local process supervisor and daemon coordinator.
  - `exec-protocol`: Generated serde schemas for IPC contracts between TypeScript and Rust.
  - `exec-cli`: Local developer CLI (`execctl`).
  - `exec-fatal-record`: High-reliability crash recording and fatal diagnostic reporting.

### 3. Audio Engine: `exec-audiod` (`packages/engine`)
- **Technology:** Rust, CoreAudio / CPAL, speexdsp-resampler, WebRTC AEC.
- **Role:** Real-time audio capture, acoustic echo cancellation, voice activity detection, and streaming input to realtime voice models.

### 4. Memory Subsystem: `execm` (`packages/memory`)
- **Technology:** Rust, SQLite vector extensions, local embeddings (`fastembed`).
- **Role:** Contextual code memory, session embeddings, and local semantic search over workspace projects.

### 5. API Gateway: `services/api`
- **Technology:** Go 1.22+, PostgreSQL with `pgvector`, Clerk authentication.
- **Role:** Cloud sync, multi-tenant organization workspaces, shared plan execution, and subscription metering.

---

## Inter-Process Communication (IPC) Contracts

1. **Renderer <-> Tauri Shell:** Typed commands defined in `packages/core/src/exec-protocol/operations.contract.json` and mirrored in `apps/desktop/src-tauri/crates/exec-protocol/`.
2. **Tauri Shell <-> Sidecars:** Standard I/O or Unix domain sockets using line-delimited JSON envelopes.
3. **Number Kind Invariant:** All opaque wire payloads preserve JSON numeric precision (integers roundtrip as integers, not coerced to `f64`).
