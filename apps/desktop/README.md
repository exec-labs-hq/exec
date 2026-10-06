# Exec desktop

The desktop app is a Tauri shell around two supervised TypeScript hosts.

```text
React UI
  │
  ├─ Rust desktop host
  │   ├─ windows, tray, hotkeys, worktree validation, SQLite, keychain
  │   ├─ Voice Input Bridge ── Voice Input Host ── exec-audiod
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
  app/              application bootstrap, console layout, shell chrome, and providers
  auth/             standalone sign-in window (auth.html)
  organization/     tenancy context, roles, and gating
  platform/         host abstraction layer (tauri/ IPC modules and clerk/ auth bridges)
  entities/         cross-feature shared domain entities (workspace-tab, workspace, harness)
  features/         19 domain-scoped feature modules (plans, reviews, conversations, etc.)
  components/       shared presentation primitives, skeletons, and icon catalog
  styles/           canonical Astryx design tokens (index.css) and window styles
src-tauri/
  src/              composition root (main.rs), daemon_supervisor/, fs/, auth/, store/
  crates/           internal crates (exec-protocol, exec-domain, exec-daemon, exec-cli)
  capabilities/     Tauri v2 capabilities (default.json)
test/               desktop integration test suite (Node.js test runner)
```

See [`docs/architecture/desktop.md`](../../docs/architecture/desktop.md) and [`AGENTS.md`](AGENTS.md) for full architectural contracts.

## Commands

```bash
make dev
make ui
npm --prefix apps/desktop run typecheck
npm --prefix apps/desktop run test:ui
npm --prefix apps/desktop run test:legacy
```

Run Rust checks with `cargo test` and `cargo clippy --all-targets -- -D warnings` from `src-tauri`.

`make dev` starts the local stack in the current terminal.
It waits for Postgres and API readiness before it starts Tauri and Vite.
The Desktop output includes diagnostics from the supervised Harness Host and Voice Input Host, with API and Desktop lines clearly labeled.
Ctrl-C stops the foreground API and Desktop process trees.
On macOS, development uses `Exec Local Dev Code Signing` when that valid local
certificate is installed, or ad-hoc signing when it is absent. A certificate is
optional for `make dev`. To choose an installed identity explicitly, set
`EXEC_LOCAL_SIGNING_IDENTITY`; use `-` to select ad-hoc signing. An explicit
identity must exist and signing failures remain visible. List available identities
with `security find-identity -v -p codesigning`.
The isolated QA launcher explicitly selects `Exec Local QA Code Signing`; set
`EXEC_LOCAL_SIGNING_IDENTITY=-` for QA without that certificate. Ad-hoc builds
cannot prove release notification delivery. Release packaging still requires a
valid `APPLE_SIGNING_IDENTITY` with `EXEC_REQUIRE_SIGNING=1`.

`make stop` gracefully stops standard local Exec development processes from this checkout, then removes the Docker-managed Postgres container and local API image.
