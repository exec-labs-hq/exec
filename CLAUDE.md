# Vox — project conventions

Vox is a voice-first agentic coding harness, structured as a package-local
monorepo: `packages/core` (the "voxy" TypeScript brain + Ink CLI),
`packages/engine` (the "voxd" Rust audio engine), and `apps/desktop` (the Tauri
app). The repo map and how the packages wire together live in
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md); the phase plan and delete/keep
ledger live in [`docs/PLAN.md`](docs/PLAN.md) — read it before structural changes.

## Spec-driven feature workflow

Future feature work is planned in the root `planning/` folder. That folder is
gitignored because feature specs, Kanban movement, and AI task plans are local
working state. Before implementing a planned feature, read `planning/README.md`,
`planning/AI_WORKFLOW.md`, `planning/KANBAN.md`, and the active
feature spec. New features start from
`planning/templates/FEATURE_SPEC.md`, get a card in
`planning/KANBAN.md`, and must be explicitly marked `Approved` before code
implementation begins. While executing, keep the feature task table and Kanban
card in sync.

Every planned code change needs a Technical PRD linked from the feature spec.
The Technical PRD captures implementation flow diagrams, affected modules,
data/control flow, APIs/protocols, code strategy, migration notes, and
verification. Design PRDs are required only for React/UI work: screens, visual
states, user flows, interactions, responsive behavior, or user-visible copy.
Store them under `planning/design-prd/`. Do not create or edit design docs for
backend-only, engine-only, protocol-only, CLI-only, test-only, or internal
refactor work. For UI work, read/write the Design PRD first, then the Technical
PRD that explains how code implements the design.

## MCP servers

DeepWiki MCP should be configured as `deepwiki` for Codex and Pi using
`https://mcp.deepwiki.com/mcp`. Use it for public GitHub repository
documentation and repo-grounded questions before generic web search. Its main
tools are `read_wiki_structure`, `read_wiki_contents`, and `ask_question`.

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
  semicolons, ~100-col. Run root `make typecheck`, `make lint`, and `make test`
  before any commit.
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
