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

## UI Design Skills (`ui-*`)

Every Exec desktop UI task starts at [`ui-design-router`](ui-design-router/SKILL.md).
It maps what you are building to one small skill per component, token, or rule.

| Group | Skills |
| :--- | :--- |
| Router and process | `ui-design-router`, `ui-ship-checklist` |
| Foundations | `ui-tokens-color`, `ui-radius-elevation`, `ui-typography`, `ui-spacing-density`, `ui-motion-interaction`, `ui-icons`, `ui-accessibility`, `ui-copy-voice`, `ui-layers-z-index` |
| Controls | `ui-button`, `ui-icon-button`, `ui-text-input`, `ui-select`, `ui-toggle-checkbox`, `ui-segmented-control`, `ui-tabs`, `ui-badge-pill`, `ui-avatar` |
| Overlays | `ui-tooltip`, `ui-popover`, `ui-menu`, `ui-drawer`, `ui-modal`, `ui-confirm-dialog` |
| Containers and layout | `ui-card`, `ui-list-row`, `ui-table`, `ui-disclosure`, `ui-page-header`, `ui-key-value-facts`, `ui-page-layout` |
| Feedback | `ui-error-notice`, `ui-banner`, `ui-empty-state`, `ui-loading`, `ui-toast` |
| Content | `ui-code-block` |
| Feature compositions | `ui-settings-page`, `ui-transcript-thread`, `ui-loops-surfaces`, `ui-source-control-surfaces`, `ui-workspace-shell`, `ui-clerk-auth` |

Single source: `.agents/skills/ui-*`.
`.claude/skills/ui-*` are symlinks to it, and `.cursor/rules/desktop-ui.mdc` points to the router.
Never fork a skill into another tool directory.
