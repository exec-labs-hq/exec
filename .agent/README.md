# Agent Knowledge Base

This folder is the institutional memory and operational toolset for agentic development on Exec.
Every rule encodes lessons learned from actual bugs, audits, and production fixes.
These are not style guidelines; they are hard contracts derived from real failures.

## Organization

```text
.agent/
├── rules/          # Invariants and domain constraints (loaded on demand)
├── skills/         # Executable developer tool recipes (Agent Skills format)
└── workflows/      # Operational protocols (bug fix, feature development, refactor)
```

## 1. Modular Rules (`rules/`)

| File | Domain & What It Governs |
| :--- | :--- |
| [`rules/modularity.md`](rules/modularity.md) | **File size budgets (<300 lines)**, single responsibility, decomposition rules. |
| [`rules/security.md`](rules/security.md) | **Security by Construction (7-stage pipeline)**, Clerk auth, keychain, and injection defense. |
| [`rules/reliability.md`](rules/reliability.md) | Process lifecycle (F1–F5), cooperative cancellation, IPC watchdog, bounded queues. |
| [`rules/design-system.md`](rules/design-system.md) | Design token contract, Astryx tokens, modal patterns, no raw hex/shadows. |
| [`rules/error-ux.md`](rules/error-ux.md) | User-facing copy rules, forbidden terms (no "sidecar", "bridge"), recovery surfaces. |
| [`rules/testing.md`](rules/testing.md) | Verification gates, regression test standard, fail-before-fix requirement. |
| [`rules/toolchain.md`](rules/toolchain.md) | Commands, environment variables, relative path contracts, generated files. |
| [`rules/naming.md`](rules/naming.md) | Brand names (Exec, Exec Console, exec-audiod, execm), copy standards. |
| [`rules/patterns.md`](rules/patterns.md) | Recurring implementation patterns: progress modal, finite IPC, Plan canvas. |

## 2. Developer Skills (`skills/`)

Executable recipes loaded strictly when task symptoms require them:

| Skill | Trigger / When to Use |
| :--- | :--- |
| [`skills/node-repl-testing`](skills/node-repl-testing/SKILL.md) | Interactive JS/TS probing, serialization tests, or isolated repros. |
| [`skills/webview-ui-debugging`](skills/webview-ui-debugging/SKILL.md) | Desktop WKWebView click/focus/hover bugs that pass in browser but fail in app. |
| [`skills/workspace-ui-preview`](skills/workspace-ui-preview/SKILL.md) | Rendering local UI components with dummy data to capture visual QA screenshots. |

## 3. Operational Workflows (`workflows/`)

Step-by-step procedures for standard agent tasks:

- [`workflows/bug-fix.md`](workflows/bug-fix.md): 8-step bug reproduction, fail-before-fix regression test, and verification.
- [`workflows/feature-development.md`](workflows/feature-development.md): Planning alignment, modular implementation (<300 lines), and gates.
- [`workflows/refactoring-giant-files.md`](workflows/refactoring-giant-files.md): Safely decomposing files >500 lines into cohesive modules.

## How to Use by Subsystem

Before modifying any code, identify the target layer and read only its corresponding rule:

| Layer / Target | Read First |
| :--- | :--- |
| **Any task (modularity & size)** | `rules/modularity.md` (<300 line health standard) |
| **Tauri shell / Rust process management** | `rules/reliability.md`, `rules/security.md` |
| **Desktop React UI** | `rules/design-system.md`, `rules/error-ux.md` |
| **Harness Host & Core TypeScript** | `rules/reliability.md`, `rules/patterns.md` |
| **Auth / Keychain / API** | `rules/security.md` |
| **Rust audio engine or memory engine** | `rules/reliability.md`, `rules/toolchain.md` |
| **Any bug fix or new feature** | `rules/testing.md` (read before writing code) |
