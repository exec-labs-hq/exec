# Vox repository architecture

Vox is a **monorepo of three packages** plus shared docs. This file is the map:
what each directory is, how the packages find each other, and why some things
live where they do — including the recurring *"why is there a `node_modules`
inside a package?"* question.

> Migrated to this layout on 2026-07-05 from a flat layout where the repo root
> doubled as the TS core package (which is what made the old root confusing).

## The tree

```
vox/
├── packages/
│   ├── core/          # "voxy" — the TypeScript brain (headless) + Ink CLI
│   │   ├── src/           kernel (agent loop), core (session/epoch spine),
│   │   │                  audio (voxd client), voice (stt/tts/dialogue),
│   │   │                  protocol (the two seams), cli (Ink), sidecar, …
│   │   ├── test/          node:test suites
│   │   ├── scripts/       provision-models, deepgram-smoke
│   │   ├── package.json   name: "voxy"  ← the package the desktop app spawns
│   │   ├── node_modules/  ← its deps (see "Why node_modules lives here")
│   │   └── .env           API keys (git-ignored; loaded from cwd at boot)
│   └── engine/        # "voxd" — the Rust audio engine (one binary)
│       ├── Cargo.toml     workspace manifest
│       └── voxd/          the crate: duplex audio, AEC, VAD, turn detection
│           └── tests/fixtures/   golden .wav test data (engine-owned)
├── apps/
│   └── desktop/       # the Tauri v2 desktop app (React UI + thin Rust shell)
│       ├── ui/            React windows: overlay (pill), hub, toast, onboarding
│       ├── src-tauri/     Rust shell: tray, hotkeys, windows, sidecar bridge
│       ├── Makefile       dev entry point (make dev / make design / make ui)
│       └── node_modules/  ← its own deps (Tauri + React)
├── docs/              # PLAN.md, ARCHITECTURE.md (this file), business-pitch, guide
├── package.json       # workspace root — no source of its own; delegates scripts
├── .gitignore
├── README.md
└── CLAUDE.md          # coding conventions (read by tooling; stays at root)
```

## The three packages

| Package | Path | Language | What it is |
|---|---|---|---|
| **voxy** (core) | `packages/core` | TypeScript | The brain: agent loop, session/epoch spine, STT/TTS/dialogue, and the Ink terminal CLI. Runs headless; every UI is a disposable view onto it. |
| **voxd** (engine) | `packages/engine` | Rust | One binary owning mechanism + perception: full-duplex audio, WebRTC echo cancellation, Silero VAD, Smart Turn v3. |
| **desktop** | `apps/desktop` | TS + Rust | Tauri app. The Rust shell (tray / hotkeys / windows) is thin; the brain is the core, spawned as a sidecar child process. |

Convention: `packages/` holds libraries and engines; `apps/` holds shippable
end-user apps. The terminal CLI ships *inside* voxy (`packages/core/src/cli`),
so it is not a separate `apps/` entry.

## How the packages find each other (the path contract)

There is **no npm dependency between them** — they wire up by process spawning
and file paths at a fixed relative layout. If you move a package, update these:

1. **desktop → core (spawn the brain).**
   `apps/desktop/src-tauri/src/sidecar/bridge.rs` finds the core by walking up
   from the executable/cwd, checking each ancestor **and its `packages/core`
   subdir** for a `package.json` named `"voxy"`. It then runs
   `<core>/node_modules/.bin/tsx src/sidecar/main.ts` with cwd `<core>`.
   Override with the `VOX_TS_ROOT` env var.
2. **core → engine (find voxd).**
   `packages/core/src/audio/engineClient.ts` resolves the binary relative to
   itself: from `packages/core`, the sibling engine is at
   `../engine/target/{release,debug}/voxd`. Override with `VOX_ENGINE_PATH`.
3. **desktop → engine.** `bridge.rs` sets `VOX_ENGINE_PATH` for the core it
   spawns, pointing at `<core>/../engine/target/release/voxd`.
4. **core scripts → engine.** `packages/core/package.json`'s `engine:build` /
   `engine:test` pass `--manifest-path ../engine/Cargo.toml`.
5. **desktop Makefile → core.** `VOX := …/packages/core` (two up, then in).

## Why `node_modules` lives *inside* each package (not just at the root)

Every JS package owns its dependencies, and npm installs them next to the
`package.json` that declares them. There are two JS packages here —
`packages/core` (Anthropic / OpenAI / ElevenLabs / ink SDKs) and `apps/desktop`
(Tauri / React) — so each has its own `node_modules`. **It is not "for the TUI"
and not a stray folder; it is the core package's dependency tree.** Deleting it
breaks the core.

This is an npm **workspace**: the root `package.json` lists the packages under
`"workspaces"`. Run `npm install` **at the root** and npm hoists shared deps and
symlinks the packages — you may then also see a `node_modules` at the root. That
is normal and expected for a workspace. Either way dependencies are derived
(git-ignored) and restored by `npm install`.

## Derived vs. source (what is safe to delete)

Everything reproducible is git-ignored and can be deleted — it comes back:

| Path | Restore with |
|---|---|
| `**/node_modules` | `npm install` |
| `**/dist` | `npm run build` |
| `**/target` (Rust) | `cargo build` / `npm run engine:build` |
| `traces/` | regenerated on every run |
| `.env` | secret — keep your own copy (`.env.example` is the template) |

Source is everything else.

## Where to work

- **Core / CLI:** `cd packages/core` → `npm run vox`, `npm test`, `npm run verify`.
- **Engine:** `npm run engine:build` / `npm run engine:test` (from `packages/core`
  or the root).
- **Desktop app:** `cd apps/desktop` → `make dev` (full stack), `make design`
  (browser UI studio: pill + hub, no Rust/sidecar), `make ui` (overlay only).
- **From the root**, workspace scripts delegate: `npm run vox`,
  `npm run typecheck`, `npm run verify`, `npm run app`, `npm run design`.
