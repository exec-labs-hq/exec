# Agent Developer Skills

This directory contains specialized, executable procedural recipes for AI coding agents developing, debugging, and verifying the Exec codebase.

> [!IMPORTANT]
> **Developer Skills vs. Product Skills:**
> - These skills (`.agent/skills/*`) are **developer tooling skills** for agents working *on* the Exec repository.
> - They are distinct from Exec's runtime domain skills (`exec-orchestrator`, `exec-worker`), which Exec publishes for end-user coding chats.

## Standard Structure

Every skill complies with the open Agent Skills specification:

```text
<skill-name>/
├── SKILL.md                 # Required: YAML frontmatter + procedural instructions
├── agents/                  # Optional: Agent-specific tool bindings
└── references/              # Optional: Deep reference scripts, recipes, and overlays
```

## Available Skills

| Skill | Purpose | When to Activate |
| :--- | :--- | :--- |
| [`fast-test-case-verify`](fast-test-case-verify/SKILL.md) | Parallel full test run, single-file inner loop | Any time you would run the whole suite more than once. |
| [`memory-optimization`](memory-optimization/SKILL.md) | Memory footprint, lazy bundles, WASM/GPU handles, scale-to-zero, bounded caches | Any edit touching caches, state maps, bundles, WebViews, Studio WASM/GPU, daemons, audio, or DB payloads. |
| [`node-repl-testing`](node-repl-testing/SKILL.md) | Fast Node REPL probing | Investigating pure JS/TS behavior, parsing, or edge cases before writing a test. |
| [`isolated-desktop-qa`](isolated-desktop-qa/SKILL.md) | Same-login virtual-display QA and WebKit debugging | Reproducing app interaction issues without taking focus from the primary desktop. |
| [`workspace-ui-preview`](workspace-ui-preview/SKILL.md) | Real browser rendering for QA | Generating realistic screenshots of UI components across multiple states. |
