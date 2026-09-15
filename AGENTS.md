# Exec - Universal Agent Engineering Contract

Project guidance for Claude Code, Codex, Pi, Antigravity, OpenCode, and all AI coding agents working in this repository.
This file is the canonical front-door contract for every agent session.

## Senior Engineering Standard

Work the way a senior staff engineer at a place like Anthropic, OpenAI, or Google would: pragmatic, unhurried, allergic to unnecessary complexity.

- **Understand Before Editing:** Trace existing boundaries, types, and logic before proposing changes.
- **Simplest Plan First:** Prefer boring, well-understood patterns. Novelty is a cost, not a feature.
- **State Invariants in Plain Sentences:** If a design needs a diagram, simplify the design first.
- **Touch Minimum Surface Area:** No speculative abstractions or flexibility for needs that do not exist.
- **Fail-Before-Fix:** Every reliability fix or bug fix must have a regression test proven to fail before the fix and pass after.

## Non-Negotiable Core Rules

- **Strict Modularity (<300 Lines):**
  - `< 300 lines`: Healthy baseline. Maintain this whenever possible.
  - `300–500 lines`: Review for decomposition (hooks, subcomponents, helper modules).
  - `500–1,000 lines`: Strong refactoring signal. Do not append broad features to files this size.
  - `1,000+ lines`: Monolith blocker. Must be decomposed before major modifications.
  - See [.agent/rules/modularity.md](.agent/rules/modularity.md).
- **Security by Construction:**
  - Apply the 7-stage data pipeline: Input -> Validation -> AuthZ -> Logic -> Data Access -> Ext Systems -> Output.
  - Never execute unsanitized shell commands (`sh -c` is prohibited; use discrete argument arrays).
  - Never commit secrets or expose backend keys in `VITE_*` bundles.
  - See [.agent/rules/security.md](.agent/rules/security.md).
- **Design System & UI Tokens:**
  - Never use raw hex colors, raw `rgba()`, raw shadows, or arbitrary border radii in UI code.
  - Use Astryx tokens: `rounded-card`, `rounded-sm`, `shadow-floating`, `shadow-panel`.
  - See [.agent/rules/design-system.md](.agent/rules/design-system.md).
- **Error Copy & Jargon:**
  - Forbidden terms in user-facing copy: `sidecar`, `local service`, `handshake`, `transport`, `rejected`, `bridge`.
  - Never use the em dash character; use a plain dash (`-`).
  - See [.agent/rules/error-ux.md](.agent/rules/error-ux.md).
- **OS Callbacks & Concurrency:**
  - Never block an OS callback, and never allow a Rust panic to cross an FFI callback boundary.
  - Bound all queues, retries, and cancellation grace periods.
  - See [.agent/rules/reliability.md](.agent/rules/reliability.md).
- **Naming Authority:**
  - Product name is **Exec**, surface is **Exec Console**, audio engine is **exec-audiod**, memory engine is **execm**.
  - See [.agent/rules/naming.md](.agent/rules/naming.md).

## Progressive Context Discovery

Do not dump entire folders into your prompt. Read only the document relevant to your active task:

| If your task touches... | Read this first |
|---|---|
| **Subsystem local context** | Local `AGENTS.md` (`apps/desktop/`, `packages/core/`, `packages/engine/`, `packages/memory/`, `services/api/`) |
| **System boundaries & IPC** | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/INDEX.md](docs/INDEX.md) |
| **Code sizing & decomposition** | [.agent/rules/modularity.md](.agent/rules/modularity.md) |
| **Process lifecycle & cancellation** | [.agent/rules/reliability.md](.agent/rules/reliability.md) |
| **Auth, Keychain, & Secrets** | [.agent/rules/security.md](.agent/rules/security.md) |
| **Desktop React UI & Astryx** | [.agent/rules/design-system.md](.agent/rules/design-system.md) |
| **Copy, UX recovery, error states** | [.agent/rules/error-ux.md](.agent/rules/error-ux.md) |
| **Verification gates & test suites** | [.agent/rules/testing.md](.agent/rules/testing.md) |
| **Standard bug-fix workflow** | [.agent/workflows/bug-fix.md](.agent/workflows/bug-fix.md) |
| **Planned feature workflow** | [.agent/workflows/feature-development.md](.agent/workflows/feature-development.md) |
| **External research & benchmarks** | [docs/research/README.md](docs/research/README.md) |

## Developer Tooling Skills

Actionable debugging recipes reside in [.agent/skills/](.agent/skills/) (catalog: [.agent/skills/catalog.json](.agent/skills/catalog.json)):
- **JavaScript / TypeScript runtime probing:** [.agent/skills/node-repl-testing/SKILL.md](.agent/skills/node-repl-testing/SKILL.md)
- **Desktop UI WKWebView click/focus debugging:** [.agent/skills/webview-ui-debugging/SKILL.md](.agent/skills/webview-ui-debugging/SKILL.md)
- **Local visual QA preview rendering:** [.agent/skills/workspace-ui-preview/SKILL.md](.agent/skills/workspace-ui-preview/SKILL.md)

## Master Verification Gates

Before marking any task `Done`, run the verification commands for the affected subsystems:

```bash
# Core TypeScript
npm --prefix packages/core run typecheck && npm --prefix packages/core test

# Desktop TypeScript
npm --prefix apps/desktop run typecheck && npm --prefix apps/desktop test

# Desktop Rust Shell
cd apps/desktop/src-tauri && cargo test && cargo clippy --all-targets -- -D warnings

# Rust Engines (Audio & Memory)
cd packages/engine && cargo test
cd packages/memory && cargo test

# Go API Gateway
cd services/api && go vet ./... && go test ./...
```

Never label a task `Done` until every applicable gate passes cleanly.
