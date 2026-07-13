# AGENTS

Project guidance for Codex, Pi, and other AI coding agents working in this repo.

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
