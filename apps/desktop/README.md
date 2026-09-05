# Exec desktop

The desktop app is a Tauri shell around two supervised TypeScript hosts.

```text
React UI
  │
  ├─ Rust desktop host
  │   ├─ windows, tray, hotkeys, worktree validation, SQLite, keychain
  │   ├─ Voice Input Bridge ── Voice Input Host ── execd
  │   └─ Harness Host Bridge ── Harness Host ── vendor coding harnesses
  │
  └─ typed Tauri commands and events only
```

The Voice Input Host handles microphone capture, realtime transport, final transcription, and local-memory requests.
It never manages coding sessions, models, tools, slash commands, or approvals.

The Harness Host is the only coding-harness boundary.
It speaks each vendor's native protocol through a pack and emits normalized UI events.
The Rust host validates every inbound frame, owns child process trees, and appends conversation history to the SQLite ledger.

## Layout

```text
ui/
  auth/             sign-in window
  console/          workspace, threads, composer, settings
  overlay/          compact voice surface
  shared/           shared IPC, hooks, and design-system components
  styles/            canonical design tokens and Astryx bridge
src-tauri/src/
  harness_host/     supervised coding-harness host bridge and runtime
  voice_input/      supervised voice-input host bridge
  store/            SQLite migrations, ledger, backups, and projections
  main.rs           composition root, windows, tray, and commands
```

## Commands

```bash
make dev
make design
make ui
npm --prefix apps/desktop run typecheck
npm --prefix apps/desktop run design:check
```

Run Rust checks with `cargo check` and `cargo test` from `src-tauri`.

`make dev` starts the local stack in the current terminal.
It waits for Postgres and API readiness before it starts Tauri and Vite.
The Desktop output includes diagnostics from the supervised Harness Host and Voice Input Host, with API and Desktop lines clearly labeled.
Ctrl-C stops the foreground API and Desktop process trees.
`make stop` gracefully stops standard local Exec development processes from this checkout, then removes the Docker-managed Postgres container and local API image.
