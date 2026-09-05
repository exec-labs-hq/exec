# Exec

Exec is a desktop workspace for external coding harnesses.
It provides one native UI for worktrees, conversations, voice input, durable local history, and harness-specific controls without reimplementing the coding agent loop.

## Architecture

```text
Exec Console
  ├─ composer, harness/model selector, slash-command palette
  ├─ worktrees and durable SQLite conversation ledger
  │
  ├─ Harness Host ── NDJSON ── vendor coding harnesses
  │                              Claude Code, Codex, Pi, OpenCode, and packs
  │
  └─ Voice Input Host ── execd ── microphone and realtime transcription
                                  final transcript → selected harness conversation
```

The Rust desktop host owns process supervision, worktree validation, keychain access, and SQLite.
The TypeScript Harness Host owns vendor SDK and CLI protocols.
The TypeScript Voice Input Host owns microphone capture and final transcripts only.
React renders the state supplied by those hosts and never receives provider secrets.

## Repository

```text
packages/core/     TypeScript Harness Host and Voice Input Host
packages/engine/   execd Rust audio engine
packages/memory/   execm Rust local-memory engine
apps/desktop/      Tauri desktop app, React UI, Rust host, local SQLite ledger
services/api/      authentication and hosted services
planning/          local product and implementation workspace
```

Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) before changing runtime boundaries.
The approved implementation plan lives in the local `planning/` workspace.

## Local development

```bash
make install
make engine
make dev
```

Useful focused commands:

```bash
make design             # browser design studio with the actual UI windows
make ui                 # overlay UI only
make voice-input-smoke  # narrow Voice Input Host handshake
make harness-check      # ensure no clean entry point reaches retired agent code
make typecheck
make lint
make test
make build
```

`make dev` is the complete local foreground workflow.
It starts Postgres, waits for its health check, applies migrations, starts the API, proves API readiness, then starts Tauri and Vite.
API and Desktop output share the invoking terminal with timestamps and stable labels, including diagnostics forwarded from supervised hosts.
Ctrl-C stops the foreground API and Desktop process trees while leaving Postgres running for inspection.
Run `make stop` from another terminal to gracefully stop standard local Exec development processes from this checkout, then remove the local Postgres container and local API image.

## Secrets and configuration

Only `VITE_*` values are placed in the browser bundle.
Clerk owns browser session refresh, while provider credentials and harness API keys stay in the operating-system keychain or server-side configuration.
Harness executable paths and per-harness configuration are controlled in Exec Settings.

Use `EXEC_ENGINE_PATH` to override the `execd` binary during development.
Use `EXEC_API_BASE_URL` for a non-secret API endpoint override.
Use `VITE_DESKTOP_PERMISSION_BYPASS=1` only for local desktop permission development.

## Verification

```bash
npm --prefix packages/core run typecheck
npm --prefix packages/core run lint
npm --prefix packages/core test
npm --prefix packages/core run protocol:check
npm --prefix apps/desktop run typecheck
npm --prefix apps/desktop run design:check
node scripts/audit-harness-cutover.mjs --gate
```

Run Rust checks from `apps/desktop/src-tauri` with the active Rust toolchain.
