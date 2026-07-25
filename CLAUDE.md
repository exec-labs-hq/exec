# Claude code guide

Project guidance for claude and other AI coding agents working in this repo.

## Engineering Standard

Approach all work — planning, code, and review — the way a senior/staff
engineer with 30+ years of experience at organizations like Google, OpenAI, or
Anthropic would: pragmatic, unhurried, and allergic to unnecessary complexity.

- Always start from the simplest plan that solves the actual, current problem.
  Simplicity is the default; complexity must be justified by a concrete
  requirement, not a hypothetical one.
- Prefer boring, well-understood approaches over clever or novel ones. Novelty
  is a cost, not a feature.
- Before writing code, be able to state the plan in a few plain sentences. If
  it takes a diagram and a list of exceptions to explain, simplify the plan
  first.
- Keep changes small and reviewable. Touch the minimum surface area needed to
  ship the feature correctly.
- Do not add abstraction, configuration, or flexibility for needs that don't
  exist yet.
- If a request implies unnecessary complexity, say so in the Feature Spec or
  Technical PRD and propose the simpler alternative before implementing.

## Required Planning Workflow

Feature work uses the root `planning/` workspace. This folder is intentionally
gitignored because feature specs, Kanban movement, and AI task plans are local
working state.

Before implementing a planned feature:

1. Read `planning/README.md`.
2. Read `planning/AI_WORKFLOW.md`.
3. Read `planning/KANBAN.md`.
4. Read the active feature spec in `planning/features/`, if one exists.
5. Read the linked Technical PRD when code changes are required.
6. Read the linked Design PRD only when React/UI, screen, user flow, interaction,
   visual state, or copy changes are required.

If `planning/` or a feature spec does not exist, create the local planning
workspace first, then create the feature spec and add a card to
`planning/KANBAN.md`. Do not implement feature code until the feature spec is
explicitly marked `Approved`.

During execution, move one task at a time through `Todo`, `In Progress`,
`Review`, `Done`, or `Blocked`. Keep the feature spec and `planning/KANBAN.md`
in sync.

## MCP Servers

DeepWiki MCP is expected to be available as `deepwiki` in Codex and Pi. It uses
the remote Streamable HTTP endpoint:

```json
{
  "mcpServers": {
    "deepwiki": {
      "url": "https://mcp.deepwiki.com/mcp"
    }
  }
}
```

Use DeepWiki for public GitHub repository documentation and repo-grounded
questions before relying on generic web search. Useful tools are
`read_wiki_structure`, `read_wiki_contents`, and `ask_question`.

## PRD Requirements

The Feature Spec is the product PRD and is always required for planned feature
work.

A Technical PRD is required before any code change. It should cover the
implementation flow, affected files/modules, data and control flow, APIs or
protocols, code strategy, migration concerns, and verification.

A Design PRD is required only for React/UI work: screens, visual states, user
flows, interactions, responsive behavior, or user-visible copy. Store it under
`planning/design-prd/`. Do not touch design docs for backend-only, engine-only,
protocol-only, CLI-only, test-only, or internal refactor work. For UI work,
write/read the Design PRD first, then the Technical PRD that explains how code
implements it.

## Repo Conventions

Also follow [`CLAUDE.md`](CLAUDE.md) for project conventions, documentation
standards, style anchors, and package layout.

## Desktop UI And Astryx

The desktop app lives under `apps/desktop`, but UI guidance is centralized here
so agents do not need nested instruction files.

Astryx v0.0.1 is the UI component system for desktop React surfaces.

Setup, once in each app entry that renders Astryx components:

```ts
import "@astryxdesign/core/reset.css";
import "@astryxdesign/core/astryx.css";
```

Workflow before writing desktop UI:

1. Run `npx astryx build "<idea>"` from `apps/desktop` to discover the closest
   page, blocks, and components.
2. Run `npx astryx template <name> [--skeleton]` when a reference layout is
   useful.
3. Run `npx astryx component <Name>` before using an unfamiliar component.

Rules:

- Full pages should use Astryx shells/layout primitives where they fit the
  surface; do not invent custom layout when the component system already covers
  it.
- Desktop UI should be sleek, modern, compact, and restrained. Prefer smaller
  typography, tight spacing, subtle borders, quiet surfaces, and lightweight
  controls that match the existing Exec Code design language. Reference images
  are inspiration, not a license to copy oversized spacing, random emoji,
  decorative color dots, or divergent chrome.
- Dense data should be rows, tables, or lists edge-to-edge. Do not wrap repeated
  list rows in cards.
- Use `StatusDot` or `Token` for status. Use `Badge` only for counts and
  enumerated states.
- Prefer component props first. Use Tailwind utilities only when backed by the
  repo's shared tokens or when matching an intentionally custom surface.
- Keep desktop UI env in the root `.env`. Vite exposes only `VITE_*` keys to the
  browser bundle; never put provider secrets or backend secrets in `VITE_*`.
- Production OAuth exchange, user creation, and session issuing belong in the
  API/desktop auth bridge, not in the standalone browser page.
## General Guidelines

Never use the em dash "—".
Use plain dash "-" instead.

When writing commit messages, NEVER auto-add your agent name as co-author.

Never manually modify CHANGELOG.md files or any files that are marked as auto-generated.

When writing or substantially editing long Markdown files, put each full sentence on its own line.
Preserve normal Markdown structure, but avoid wrapping multiple sentences onto one physical line.

When making technical decisions, do not give much weight to development cost.
Instead, prefer quality, simplicity, robustness, scalability, and long term maintainability.

When doing bug fixes, always start with reproducing the bug in an E2E setting as closely aligned with how an end user experiences it.
This makes sure you find the real problem so your fix will actually solve it.

When end-to-end testing a product, be picky about the UI you see and be obsessed with pixel perfection.
If something clearly looks off, even if it is not directly related to what you are doing, try to get it fixed along the way.

Apply that same high standard to engineering excellence: lint, test failures, and test flakiness.
If you see one, even if it is not caused by what you are working on right now, still get it fixed.
