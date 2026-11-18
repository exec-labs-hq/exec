# Shared Agent Capabilities (`.agents/`)

Canonical shared capability layer adhering to the open **Agent Skills specification**.
All AI coding agents (Claude, Codex, Antigravity, Cursor, Copilot) discover reusable procedures here.

## 1. Directory Structure

```text
.agents/
├── skills/           # Reusable agent procedures (each has a SKILL.md)
│   ├── cross-service-change/
│   ├── contract-change/
│   ├── debug-runtime/
│   ├── desktop-architecture/
│   ├── repo-map/
│   ├── verify/
│   ├── bug-fix/
│   ├── feature-development/
│   ├── refactoring-giant-files/
│   ├── node-repl-testing/
│   ├── isolated-desktop-qa/
│   ├── memory-optimization/
│   └── workspace-ui-preview/
├── rules/            # Symlink to docs/architecture/ (backward compatibility)
└── README.md
```

## 2. Separation of Concerns
- **Instructions:** Contained in `AGENTS.md`.
- **Procedures / Skills:** Contained in `.agents/skills/`.
- **Knowledge / Architecture:** Contained in `docs/architecture/` and `docs/contracts/`.
- **Enforcement:** Enforced deterministically via `scripts/agents/agent-verify` and CI.
