# Exec repository architecture

Exec is a desktop workspace that hosts external coding harnesses.
It deliberately does not contain a second coding-agent loop.

## Runtime ownership

```text
React windows
  │  typed commands and events
  ▼
Rust desktop host
  ├─ SQLite ledger, keychain, worktree validation, process supervision
  ├─ Harness Host bridge ── TypeScript Harness Host ── coding-harness packs
  └─ Voice Input bridge ── TypeScript Voice Input Host ── execd and realtime voice
```

The Rust desktop host is the trust boundary.
It owns local persistence, executable paths, secrets, and child process trees.
The TypeScript hosts never receive Tauri authority and never open SQLite directly.

Harness Host owns vendor protocol integration.
Each pack may expose its own models, slash commands, settings targets, native approval flow, and event stream.
The host normalizes reliable transport and durable event data without flattening vendor semantics.

Voice Input Host owns microphone capture, audio playback coordination, realtime transport, final transcription, and local-memory calls.
It has no coding-session, tool, model-selection, slash-command, or approval API.
The desktop console delivers a final transcript to the selected Harness Host conversation.

## Repository map

```text
packages/
  core/        TypeScript Harness Host and Voice Input Host
  engine/      execd Rust audio engine
  memory/      execm Rust local-memory engine
apps/
  desktop/     React windows, Tauri shell, host bridges, SQLite ledger
services/
  api/         authentication and hosted services
planning/      local feature specs, technical PRDs, design PRDs, and Kanban
```

Each JavaScript package owns its own `node_modules` directory because the repository root is intentionally not an npm workspace package.
Run `make install` from the root to install both JavaScript dependency trees.

## Durable conversation data

The desktop SQLite ledger is the single local source of truth for conversations.
A repository contains worktrees.
Each worktree may contain many harness-bound conversations.
Each conversation stores an append-only stream of human messages, harness messages, tool activity, approvals, artifacts, and resume metadata.

Large immutable artifacts remain in the application-managed `exec` artifact directory and are referenced by content-addressed metadata in SQLite.
The database stays local unless a person explicitly enables a future repository-sharing policy.

## UI boundaries

The renderer uses typed Tauri commands for operations and typed events for updates.
It does not start child processes, read the keychain, write SQLite, or call coding vendors directly.
The console has the workspace, thread, composer, harness selector, model selector, and harness-specific slash-command palette.
The overlay is the compact voice surface.
Authentication uses a full desktop sign-in window, sends provider verification to the system browser through Tauri's scoped Opener plugin, and returns through a validated native callback.
The auth WebView remains on Exec throughout the provider flow.
Signed-in work remains in Exec Console.

The design system is defined in `apps/desktop/ui/styles/index.css` and imported once by each window.
Run `npm --prefix apps/desktop run design:check` after UI changes.

## Process lifecycle

The Rust host starts each TypeScript host as a supervised process group.
Shutdown sends a bounded polite request first and terminates the complete process group if the request does not finish.
Outbound NDJSON uses bounded queues with a dedicated priority lane for cancellation and shutdown.
Inbound frames are versioned, size-limited, validated, ordered per scope, and rejected before they reach the renderer or ledger.

## Development commands

```bash
make install
make engine
make dev
make design
make ui
make voice-input-smoke
make harness-check
```

Run `npm --prefix packages/core run protocol:check` after changing either host protocol.
Run the desktop TypeScript and Rust checks before merging changes to the host boundary.
