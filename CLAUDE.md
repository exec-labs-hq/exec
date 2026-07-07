# Vox — project conventions

Vox is a voice-first agentic coding harness, structured as an npm-workspace
monorepo: `packages/core` (the "voxy" TypeScript brain + Ink CLI),
`packages/engine` (the "voxd" Rust audio engine), and `apps/desktop` (the Tauri
app). The repo map and how the packages wire together live in
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md); the phase plan and delete/keep
ledger live in [`docs/PLAN.md`](docs/PLAN.md) — read it before structural changes.

## Code documentation standard (mandatory, TS and Rust)

The maintainer does not read Rust. Every file must be understandable from its
comments alone. One pattern everywhere:

1. **File header** (TS `/** … */`, Rust `//! …`), 2–8 lines:
   - What this file is.
   - Why it exists (what breaks without it).
   - How it fits: who calls it, what it calls (one-line data flow is ideal,
     e.g. `mic → AEC → frames → core`).
2. **Every exported/public symbol** gets a doc comment (TS `/** … */` on
   exports, Rust `///` on `pub` items): what it does and why — never a
   restatement of the signature.
3. **Section separators** in files > ~150 lines:
   `// --- section name ---------------------------------------------------`
4. **Inline comments explain constraints and decisions**, not mechanics.
   Good: `// ring buffer stays ≤100ms so barge-in flush feels instant`.
   Bad: `// increment the counter`.
5. **Rust extra** (non-Rust readers): each module's `//!` header ends with a
   short *Plain English* paragraph describing the moving parts (threads,
   channels, buffers) with no Rust jargon. Prefer simple, boring Rust; when an
   unavoidable idiom appears (lifetimes, `Arc<Mutex<…>>`, traits), one inline
   comment says what it means in plain words.
6. Errors quoted exactly; protocol messages documented at the definition site.

## Style anchors

- TypeScript: strict mode, ESM (`.js` import suffixes), 2-space, single quotes,
  semicolons, ~100-col. `npm run typecheck && npm run lint && npm test` must
  pass before any commit.
- Rust (`packages/engine/`, `apps/desktop/src-tauri/`): `cargo fmt` +
  `cargo clippy -- -D warnings` clean.
- No `any` crossing a protocol seam (`packages/core/src/protocol/`).
- Deletions land in the same change as their replacement (docs/PLAN.md ledger).

## Layout (see docs/ARCHITECTURE.md for the full map)

`packages/core/` — the "voxy" TS brain: `src/protocol/` the two seams ·
`src/kernel/` agent loop · `src/core/` session domain · `src/audio/` engine
client · `src/voice/` stt/tts/dialogue · `src/cli/` Ink client (imports protocol
only). `packages/engine/` — the Rust `voxd` audio engine. `apps/desktop/` — the
Tauri app (`ui/` React windows · `src-tauri/` Rust shell).
