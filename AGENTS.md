# Exec - Agent Guide

Project guidance for Codex, Pi, and all AI coding agents working in this repo.
This file is the required first read for every agent session.
The `.agent/` folder contains the full institutional knowledge base.

## Start Here

| Question | Read this first |
|---|---|
| Starting any feature or bug | `planning/AI_WORKFLOW.md`, `planning/KANBAN.md` |
| Reliability, process lifecycle, cancellation | `.agent/reliability.md` |
| Security, secrets, auth, keychain | `.agent/security.md` |
| Desktop UI, design tokens, Astryx | `.agent/design-system.md` |
| Error copy, recovery UX, user-facing language | `.agent/error-ux.md` |
| Tests, verification gates, what must pass | `.agent/testing.md` |
| Commands, env vars, toolchain, generated files | `.agent/toolchain.md` |
| Brand naming, identifiers, copy rules | `.agent/naming.md` |
| Recurring implementation patterns | `.agent/patterns.md` |
| The plan document, its editor, diagrams, or agent edits to a plan | `.agent/patterns.md` "Pattern: The Plan Canvas" |
| JavaScript or TypeScript runtime probing | `skills/node-repl-testing/SKILL.md` |
| A desktop UI interaction that fails only in the app | `skills/webview-ui-debugging/SKILL.md` |

## Engineering Standard

Work the way a senior/staff engineer at a place like Google, OpenAI, or Anthropic would: pragmatic, unhurried, allergic to unnecessary complexity.

- Start from the simplest plan that solves the actual problem.
  Complexity must be justified by a concrete requirement, not a hypothetical.
- Prefer boring, well-understood approaches.
  Novelty is a cost, not a feature.
- State the plan in plain sentences before writing code.
  If it needs a diagram, simplify the plan first.
- Touch the minimum surface area needed.
  No abstraction or flexibility for needs that do not exist yet.
- If a request implies unnecessary complexity, say so and propose the simpler alternative first.

## Planning Workflow (Required)

Feature work requires the `planning/` workspace.
That folder is gitignored - it is local working state.

Before implementing any planned feature:

1. Read `planning/README.md`.
2. Read `planning/AI_WORKFLOW.md`.
3. Read `planning/KANBAN.md`.
4. Read the active feature spec in `planning/features/`.
5. Read the linked Technical PRD when code changes are required.
6. Read the linked Design PRD when React/UI, screen, user flow, interaction, visual state, or copy changes are required.

If `planning/` or a feature spec does not exist, create the local planning workspace first, then create the spec and add a card to `planning/KANBAN.md`.
Do not write feature code until the spec is explicitly marked `Approved`.

Move one task at a time through `Todo`, `In Progress`, `Review`, `Done`, or `Blocked`.
Keep the feature spec and `planning/KANBAN.md` in sync at all times.

## PRD Requirements

The Feature Spec is the product PRD and is always required for planned feature work.

A Technical PRD is required before any code change.
It must cover implementation flow, affected files/modules, data and control flow, APIs or protocols, code strategy, migration concerns, and verification.

A Design PRD is required only for React/UI work: screens, visual states, user flows, interactions, responsive behavior, or user-visible copy.
Store it under `planning/design-prd/`.
Do not touch design docs for backend-only, engine-only, protocol-only, CLI-only, test-only, or internal refactor work.
For UI work, write the Design PRD first, then the Technical PRD.

## Repo Layout

```
exec/
├── packages/core/      exec-core - TypeScript brain + Ink CLI (headless)
├── packages/engine/    execd - Rust audio engine (full-duplex, AEC, VAD)
├── packages/memory/    execm - Rust local memory engine (WAL, indexes, graph)
├── apps/desktop/       Tauri v2 desktop app (React UI + thin Rust shell)
├── services/api/       Go API (auth, inference gateway, usage)
├── docs/               ARCHITECTURE.md, PLAN.md
├── planning/           gitignored local planning workspace
├── scripts/            reliability audit, fault harness, dev stack
├── .agent/             institutional knowledge base (read sub-docs per layer)
└── .claude/            Claude-specific settings
```

Packages wire to each other by **fixed relative file paths, not npm deps**.
See `.agent/toolchain.md` for path contracts and `docs/ARCHITECTURE.md` for the full map.

## Desktop UI and Astryx

The desktop app lives under `apps/desktop`.
UI guidance is centralized in `.agent/design-system.md` - read that before any UI work.

Astryx v0.0.1 is the component system.
Setup in each entry that renders Astryx components:

```ts
import '@astryxdesign/core/reset.css';
import '@astryxdesign/core/astryx.css';
```

Run before writing any desktop UI:

```sh
npx astryx build "<idea>" --cwd apps/desktop
npx astryx component <Name> --cwd apps/desktop
```

## Reliability Learning Workflow

Use this structure for every crash, reconnect, stalled task, missing response, or false recovery screen.

1. Reproduce the user-visible behavior through the real application path.
2. Record evidence from the process tree, application logs, SQLite, and the UI before changing code.
3. Identify the exact failing boundary.
   Distinguish the desktop process, optional services, Harness Host, coding harness, API, and database instead of calling all of them "Exec".
4. State the violated invariant in one sentence.
5. Apply the smallest fix at the boundary that owns the invariant.
6. Prove the old behavior fails and the corrected behavior passes.
7. Record the reusable rule in `.agent/reliability.md` when the lesson applies beyond one incident.

Never infer that the application crashed merely because a recovery screen appeared.
Confirm which process exited, which service changed health, and whether durable work committed successfully.
If current logs cannot prove the trigger, say that explicitly and add safe diagnostics before claiming a root cause.

### Main Thread and Callback Safety

- Never perform subprocess waits, network calls, SQLite work, filesystem scans, blocking channel receives, or unbounded mutex waits on the UI main thread.
- A UI command should validate quickly, hand work to a bounded worker, and return without waiting for the complete operation.
- Publish progress and completion back through events or state updates.
- OS-owned callbacks are stricter than the UI main thread.
  They may read atomics, perform bounded non-blocking handoff, and return.
- Never call window getters, allocate heavily, perform IO, or acquire contended locks from an OS-owned callback.
- Never allow a Rust panic to cross an FFI callback.
  See `.agent/reliability.md` for the full callback contract.

### Ordering, Identity, and Concurrency

- Claim request identity at wire admission, before dispatching work onto asynchronous lanes.
- Arrival order and execution order are different concepts.
  Never use execution order to decide whether an earlier request is a duplicate.
- Every admitted request must receive exactly one terminal response.
- True duplicate IDs must not execute twice or settle a different caller.
- Keep queues, retries, waits, and retained identifiers bounded.

### Optional Subsystem Isolation

- An optional subsystem such as voice must never define global application health.
- Model health per subsystem and block only the features that depend on the failed subsystem.
- A failed health query means health is unknown, not automatically unavailable.
- A later authoritative healthy result must clear stale failure state.
- Disabled subsystems must not start processes, register hotkeys, bind sessions, show controls, or emit failure recovery UI.
- Keep one source of truth for feature activation so native and renderer behavior cannot drift.

### Durable Evidence

- SQLite transcript state proves what committed, but it does not replace operational diagnostics.
- Record health transitions and process lifecycle failures with timestamp, subsystem, process epoch, request ID when safe, and a non-sensitive reason code.
- Never log user prompts, credentials, environment secrets, or full command output merely to improve diagnostics.
- Correlate UI state, process state, protocol requests, and SQLite rows with stable identifiers.

## Non-Negotiable Rules

These apply to every change, regardless of scope:

- Never commit secrets of any kind.
  Never put backend or provider secrets in `VITE_*` env vars.
- Never show developer or internal terms to users.
  Forbidden in user-facing copy: sidecar, local service, handshake, transport, rejected, bridge.
  See `.agent/error-ux.md`.
- Never use raw hex colors, raw rgba(), raw shadow values, or raw border-radius values in UI code.
  Use design system tokens. See `.agent/design-system.md`.
- Never use `rounded-xl`, `rounded-lg`, `rounded-md`, `shadow-xl`, `shadow-2xl` as semantic choices.
  Use `rounded-card`, `rounded-sm`, `shadow-floating`, `shadow-panel`.
- Every reliability fix must have a regression test proven to fail before the fix and pass after.
  See `.agent/testing.md`.
- Never label a task `Done` until every gate in `.agent/testing.md` passes.
- Product name is **Exec**, surface is **Exec Console**, audio engine is **execd**, memory engine is **execm**.
  See `.agent/naming.md`.
- Never use the em dash character.
  Use a plain dash instead.
- Never auto-add agent name as co-author in commit messages.
- Never manually edit CHANGELOG.md or any auto-generated file.
- Never block a callback the OS owns, and never let a Rust panic reach one.
  See `.agent/reliability.md` "Never block a callback the OS owns".

## MCP Servers

DeepWiki MCP is available as `deepwiki`:

```json
{
  "mcpServers": {
    "deepwiki": { "url": "https://mcp.deepwiki.com/mcp" }
  }
}
```

Use `read_wiki_structure`, `read_wiki_contents`, and `ask_question` for public GitHub repo questions before generic web search.
