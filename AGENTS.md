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
