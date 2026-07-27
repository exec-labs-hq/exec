# Exec repository architecture

Exec is a **monorepo of three packages** plus shared docs. This file is the map:
what each directory is, how the packages find each other, and why some things
live where they do — including the recurring *"why is there a `node_modules`
inside a package?"* question.

> Migrated to this layout on 2026-07-05 from a flat layout where the repo root
> doubled as the TS core package (which is what made the old root confusing).

## The tree

```
exec/
├── packages/
│   ├── core/          # "exec-core" — the TypeScript brain (headless) + Ink CLI
│   │   ├── src/           kernel (agent loop), core (session/epoch spine),
│   │   │                  audio (execd client), voice (stt/tts/dialogue),
│   │   │                  protocol (the two seams), cli (Ink), sidecar, …
│   │   ├── test/          node:test suites
│   │   ├── scripts/       provision-models, deepgram-smoke
│   │   ├── package.json   name: "exec-core"  ← the package the desktop app spawns
│   │   └── node_modules/  ← its deps (see "Why node_modules lives here")
│   └── engine/        # "execd" — the Rust audio engine (one binary)
│       ├── Cargo.toml     workspace manifest
│       └── execd/          the crate: duplex audio, AEC, VAD, turn detection
│           └── tests/fixtures/   golden .wav test data (engine-owned)
├── apps/
│   └── desktop/       # the Tauri v2 desktop app (React UI + thin Rust shell)
│       ├── ui/            React windows: overlay (pill), hub, toast, onboarding
│       ├── src-tauri/     Rust shell: tray, hotkeys, windows, sidecar bridge
│       ├── package.json   name: "app-native"  ← the desktop package
│       └── node_modules/  ← its own deps (Tauri + React)
├── docs/              # PLAN.md, ARCHITECTURE.md (this file), business-pitch, guide
├── Makefile           # root command surface (make dev / make design / make ui)
├── .env.example       # development env template; copy to .env locally
├── .gitignore
├── README.md
└── CLAUDE.md          # coding conventions (read by tooling; stays at root)
```

## The three packages

| Package | Path | Language | What it is |
|---|---|---|---|
| **exec-core** (core) | `packages/core` | TypeScript | The brain: agent loop, session/epoch spine, STT/TTS/dialogue, and the Ink terminal CLI. Runs headless; every UI is a disposable view onto it. |
| **execd** (engine) | `packages/engine` | Rust | One binary owning mechanism + perception: full-duplex audio, WebRTC echo cancellation, Silero VAD, Smart Turn v3. |
| **desktop** | `apps/desktop` | TS + Rust | Tauri app. The Rust shell (tray / hotkeys / windows) is thin; the brain is the core, spawned as a sidecar child process. |

Convention: `packages/` holds libraries and engines; `apps/` holds shippable
end-user apps. The terminal CLI ships *inside* exec-core (`packages/core/src/cli`),
so it is not a separate `apps/` entry.

## How the packages find each other (the path contract)

There is **no npm dependency between them** — they wire up by process spawning
and file paths at a fixed relative layout. If you move a package, update these:

1. **desktop → core (spawn the brain).**
   `apps/desktop/src-tauri/src/sidecar/bridge.rs` finds the core by walking up
   from the executable/cwd, checking each ancestor **and its `packages/core`
   subdir** for a `package.json` named `"exec-core"`. It then runs
   `<core>/node_modules/.bin/tsx src/sidecar/main.ts` with cwd `<core>`.
   Override with the `EXEC_TS_ROOT` env var.
2. **core → engine (find execd).**
   `packages/core/src/audio/engineClient.ts` resolves the binary relative to
   itself: from `packages/core`, the sibling engine is at
   `../engine/target/{release,debug}/execd`. Override with `EXEC_ENGINE_PATH`.
3. **desktop → engine.** `bridge.rs` sets `EXEC_ENGINE_PATH` for the core it
   spawns, pointing at `<core>/../engine/target/release/execd`.
4. **core scripts → engine.** `packages/core/package.json`'s `engine:build` /
   `engine:test` pass `--manifest-path ../engine/Cargo.toml`.
5. **desktop Makefile → core.** `VOX := …/packages/core` (two up, then in).

## Why `node_modules` lives inside each package

Every JS package owns its dependencies, and npm installs them next to the
`package.json` that declares them. There are two JS packages here —
`packages/core` (Anthropic / OpenAI / ElevenLabs / ink SDKs) and `apps/desktop`
(Tauri / React) — so each has its own `node_modules`. **It is not "for the TUI"
and not a stray folder; it is the core package's dependency tree.** Deleting it
breaks the core.

The repo root is intentionally **not** an npm workspace package. There is no
root `package.json`; the root `Makefile` runs package commands with
`npm --prefix ...` so installs stay package-local. Run `make install` at the
root, not `npm install`, to restore JS dependencies.

## Derived vs. source (what is safe to delete)

Everything reproducible is git-ignored and can be deleted — it comes back:

| Path | Restore with |
|---|---|
| `apps/desktop/node_modules` | `make install` |
| `packages/core/node_modules` | `make install` |
| `**/dist` | `make build` |
| `**/target` (Rust) | `cargo build` / `make engine` |
| `traces/` | regenerated on every run |
| `.env` | secret — keep your own root copy (`.env.example` is the template) |

Source is everything else.

## Where to work

- **Core / CLI:** root `make exec`, `make test`, `make verify`; or run npm
  package scripts from `packages/core`.
- **Engine:** root `make engine` / `make engine-test`; or run npm package
  scripts from `packages/core`.
- **Desktop app:** root `make dev` (full stack), `make design` (browser UI
  studio: pill + hub, no Rust/sidecar), `make ui` (overlay only).
- **Dependency install:** root `make install`; do not run `npm install` at the
  repo root because the root is not an npm package.

## Who owns a child process

Exec spawns child processes from several places, and the rule is the same everywhere: no child may outlive the process that started it.

| Owner | Children | Termination |
|---|---|---|
| Desktop host (`apps/desktop/src-tauri`) | `git`, scaffold CLIs (`npx`, `uv`), `open`/`explorer` | `operation/process.rs` puts every child in its own process group, registers the group leader in `ChildProcessRegistry`, and escalates TERM → grace → KILL on cancellation, deadline, or app exit. |
| Desktop host | the TS core sidecar | `sidecar/bridge.rs` spawns it in its own group and kills the tree on shutdown, so no headless `node` keeps the microphone. |
| TS core (`packages/core`) | Bash/Git/skill/worktree tools, `execd`, `execm` | `reliability/processSupervisor.ts` owns isolated groups, bounded output, inactivity/hard deadlines, and TERM → KILL. |
| Dev scripts | the whole dev stack | `scripts/run-bounded.mjs` forwards signals and reaps the group. |

Two consequences are easy to get wrong and are therefore enforced by tests.

A child in its own process group does **not** die when Exec dies.
That isolation is deliberate (it lets cancellation kill a whole subtree), but it means quitting the app must explicitly drain `ChildProcessRegistry`; flipping a cancellation token is not enough, because the async runtime stops with the event loop and the owning task may never run again.

Cancellation of long work is cooperative first, forceful second.
The memory daemon (`packages/memory`) reads control frames on a dedicated thread so `cancel`/`shutdown` are never queued behind a long index, and long operations poll a cancellation token.
Killing a service is the escalation for a process that ignores cooperative cancellation, never the everyday mechanism, because it would also destroy unrelated in-flight requests and warm caches.
