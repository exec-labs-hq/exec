# Exec - Universal Agent Engineering Contract

Universal guidance for Claude Code, Codex, Pi, Antigravity, OpenCode, and all AI coding agents working in this monorepo.
This file is the canonical front-door contract for every agent session.

## Senior Engineering Standard

Work the way a senior staff engineer at a place like Anthropic, OpenAI, or Google would: pragmatic, unhurried, allergic to unnecessary complexity.

- **Understand Before Editing:** Trace existing boundaries, types, and logic before proposing changes.
- **Simplest Plan First:** Prefer boring, well-understood patterns. Novelty is a cost, not a feature.
- **State Invariants in Plain Sentences:** If a design needs a diagram, simplify the design first.
- **Touch Minimum Surface Area:** No speculative abstractions or flexibility for needs that do not exist.
- **Fail-Before-Fix:** Every reliability fix or bug fix must have a regression test proven to fail before the fix and pass after.

## Non-Negotiable Core Invariants

- **Strict Modularity (<300 Lines):**
  - `< 300 lines`: Healthy baseline. Mandatory for newly created files.
  - `300–500 lines`: Review for decomposition (hooks, subcomponents, helper modules).
  - `500–1,000 lines`: Strong refactoring signal. Do not append broad features to files this size.
  - See [`docs/architecture/modularity.md`](docs/architecture/modularity.md).
- **Security by Construction:**
  - Apply the 7-stage data pipeline: Input -> Validation -> AuthZ -> Logic -> Data Access -> Ext Systems -> Output.
  - Never execute unsanitized shell commands (`sh -c` is prohibited; use discrete argument arrays).
  - Never commit secrets or expose backend keys in `VITE_*` bundles.
  - See [`docs/architecture/security.md`](docs/architecture/security.md).
- **UI Work Starts At The Router:** For any desktop UI change, read [`.agents/skills/ui-design-router/SKILL.md`](.agents/skills/ui-design-router/SKILL.md) first. It routes to one `ui-*` skill per component, token, and rule (button, card, drawer, modal, list rows, errors, and more). Finish with `ui-ship-checklist`.
- **Design System & UI Tokens:**
  - Never use raw hex colors, raw `rgba()`, raw shadows, or arbitrary border radii in UI code.
  - Use Astryx tokens: `rounded-card`, `rounded-sm`, `shadow-floating`, `shadow-panel`.
  - See [`docs/architecture/design-system.md`](docs/architecture/design-system.md).
- **Error Copy & Jargon:**
  - Forbidden terms in user-facing copy: `sidecar`, `local service`, `handshake`, `transport`, `rejected`, `bridge`.
  - Never use the em dash character; use a plain dash (`-`).
  - See [`docs/architecture/error-ux.md`](docs/architecture/error-ux.md).
- **OS Callbacks & Concurrency:**
  - Never block an OS callback, and never allow a Rust panic to cross an FFI callback boundary.
  - Bound all queues, retries, and cancellation grace periods.
  - See [`docs/architecture/reliability.md`](docs/architecture/reliability.md).
- **Memory, Lifecycle & Footprint by Construction (Every Edit):**
  - Never apply arbitrary count/LRU eviction to live ownership state (tabs, dirty buffers, active PTY/Studio sessions, paid media); byte-cap every pure cache (subtracting overwritten keys) and guard async writes with mount/session epochs.
  - Never eagerly import heavy UI or SDK engines (`monaco-editor`, `canvaskit-wasm`, `yoga-layout`, `mermaid`, `pdfjs-dist`, `@xterm/*`, `katex`, Clerk account UI, ACP/Claude/Pi SDKs) into cold-boot entrypoints; clear rejected singleton promises so retries work.
  - Deterministically release WASM/Skia handles (`try/finally`), inactive WebGL/GPU backings, `ownerDocument`/`defaultView` listeners, timers, and SQLite/process resources (`0` hidden `rAF`s, `0` idle polling loops).
  - Serialize zero-lease child-host retirement under the same lock as lease admission, bound wire/SQL payload sizes before allocation, and load [`.agents/skills/memory-optimization/SKILL.md`](.agents/skills/memory-optimization/SKILL.md) plus [`docs/architecture/footprint.md`](docs/architecture/footprint.md) whenever touching caches, bundles, lifecycles, WebViews, WASM/GPU, daemons, audio, or DB queries.
- **Verification Is Parallel And Mandatory (`fast-test-case-verify`):**
  - Full verification is ONLY `bash scripts/agents/agent-verify`. Never run subsystem test suites one after another, and never loop the full suite while coding.
  - While coding, run only the single test file you touch. Run `agent-verify` once before `Done`.
  - Don't run all of the test cases all at the same time while checking or testing the feature. Instead, run specific test cases that you actually changed, you have actually created, or the files that you have actually changed. This will actually save a lot of time.
  - See [`.agents/skills/fast-test-case-verify/SKILL.md`](.agents/skills/fast-test-case-verify/SKILL.md).
- **Logging By Construction (Every Feature):**
  - Every new failure path, external call, retry, and lifecycle transition logs through the language adapter: Go `slog` via `internal/logging`, Rust `tracing` via `exec-runtime-logging`, Node `packages/core/src/logging`, renderer `platform/logging`.
  - Never use `console.*`, `eprintln!`, `println!`, `fmt.Print*`, or a hand-built logger for diagnostics, and never log prompts, content, tokens, bodies, or free-form error text.
  - Load [`.agents/skills/logs/SKILL.md`](.agents/skills/logs/SKILL.md) whenever you add or change code that can fail or cross a process boundary.
- **Metrics By Construction (Every Feature):**
  - Every new user-facing surface, external call, refusal, retry, and place where data can be lost records a metric through the catalog adapters: Go `internal/metrics`, Rust `exec-runtime-metrics`, Node `packages/core/src/metrics`, renderer `platform/metrics`.
  - A metric is added to `packages/core/src/metrics/catalog.json` first, with closed label values, then recorded through the generated name. Never build a Prometheus collector by hand, never put an id, path, prompt, or error text in a label, and never add a metric that drives no decision.
  - Usage data is on by default with a switch in Settings, and `DO_NOT_TRACK=1` always wins.
  - Load [`.agents/skills/metrics/SKILL.md`](.agents/skills/metrics/SKILL.md) whenever you add or change code that can fail, refuse, or cross a process boundary.
- **Naming Authority:**
  - Product name is **Exec**, surface is **Exec Console**, audio engine is **exec-audiod**.
  - See [`docs/architecture/naming.md`](docs/architecture/naming.md).

## Service Directory Structure & Where to Create Files

Every service has an unambiguous file placement contract. Never guess file locations:

### 1. Desktop Application (`apps/desktop/`)
- `ui/app/`: Window composition, layout regions (`ConsoleAppLayout`), routing (`model/route.ts`), lifecycle, root providers.
- `ui/auth/`: Standalone secondary authentication window (`auth.html`, OAuth providers).
- `ui/components/`: Reusable presentation primitives ONLY (buttons, modals, skeletons, generic hooks, icons). Zero feature business logic.
- `ui/entities/`: Cross-feature domain entities (`workspace`, `workspace-tab`, `agent-session`, `harness`). Pure models, contracts, reducers.
- `ui/features/<feature>/`: 19 domain-scoped user features (`conversations`, `terminal`, `loops`, `plans`, `reviews`, `usage`, etc.).
  - Mandatory internal layout: `public.ts` (barrel export), `model/` (logic/types <100L), `api/` (IPC calls), `runtime/` (hooks <200L), `components/` (views <200L), `screens/` (pages), `__tests__/`.
- `ui/platform/`: Host platform drivers isolating React from raw OS/Tauri. `platform/tauri/` (typed IPC via `invokeFinite` with 45s watchdog), `platform/clerk/` (native auth bridge).
- `ui/styles/`: Astryx design tokens, Tailwind v4 theme, window geometry (`console.css`).
- `src-tauri/src/`: Privileged Rust Tauri v2 shell, commands, daemon supervision, SQLite storage (`store.rs`).
- `src-tauri/crates/`: Internal Rust crates (`exec-protocol`, `exec-domain`, `exec-daemon`, `exec-fatal-record`).
- `native/exec-media/`: Short-lived macOS Swift media helper (`exec-media.app`) for AVFoundation probing, proxy/poster/peaks/sprite derivation, WebKit motion capture, and video export composition.

### 2. Core Library (`packages/core/`)
- `src/harness-host/`: Coding harness orchestrator, adapter registry (`packs/claude_code`, `packs/codex`, `packs/pi`, `packs/opencode`), JSON-RPC transports.
- `src/voice-input/`: Supervised voice capture runtime, prompt engineering, audio bridges.
- `src/exec-protocol/`: JSON schemas (`protocol.schema.json`) and generated TypeScript models.
- `test/`: Node test runner unit and integration tests.


### 3. Studio & Video Editor Libraries (`packages/studio/`, `packages/editor/`)
- `packages/studio/`: Canvas document engine, Yjs synchronization, per-actor undo, and supervised headless Studio host (`packages/host/`).
- `packages/editor/`: Pure TypeScript Editor timeline model, compiler, export planner, motion kit, 21 gallery motion blocks, and lint rules. Preserves the `"exec-video"` Vite/TS package alias (`exec-video/*`) and `video_*` MCP tool surface for compatibility.
### 4. Native Audio Engine (`packages/engine/`)
- `execd/src/`: Low-latency Rust audio engine (`exec-audiod`), AEC (`aec.rs`), VAD (`detect/`), full-duplex pipeline (`duplex.rs`), circular buffers (`ring.rs`), stdio IPC (`protocol.rs`).

### 5. API Gateway (`services/api/`)
- `cmd/api/`: Cloud API entry point.
- `cmd/migrate/`: CLI database migration runner.
- `internal/http/`: Router setup, Clerk auth middleware, CORS.
- `internal/db/`: Postgres database pool, pgvector semantic search.
- `internal/<domain>/`: Scoped domain services (`plans`, `loops`, `usage`, `realtime`, `orchestration`).
- `migrations/`: Forward/backward SQL migrations (`*.sql`).

## Progressive Context Discovery

Do not dump entire folders into your prompt. Read only the document relevant to your active task:

| If your task touches... | Read this first |
|---|---|
| **Subsystem local context** | Local `AGENTS.md` (`apps/desktop/`, `packages/core/`, `packages/engine/`, `services/api/`) |
| **System topology & blast radius** | [`docs/agent-context/service-map.md`](docs/agent-context/service-map.md) & [`dependency-map.md`](docs/agent-context/dependency-map.md) |
| **Desktop architecture & folders** | [`docs/architecture/desktop.md`](docs/architecture/desktop.md) and [`apps/desktop/AGENTS.md`](apps/desktop/AGENTS.md) |
| **System boundaries & IPC** | [`docs/architecture/system.md`](docs/architecture/system.md) and [`docs/contracts/ipc.md`](docs/contracts/ipc.md) |
| **Code sizing & decomposition** | [`docs/architecture/modularity.md`](docs/architecture/modularity.md) |
| **Memory, bundles, & footprint** | [`docs/architecture/footprint.md`](docs/architecture/footprint.md) and [`.agents/skills/memory-optimization/SKILL.md`](.agents/skills/memory-optimization/SKILL.md) |
| **Process lifecycle & cancellation** | [`docs/architecture/reliability.md`](docs/architecture/reliability.md) |
| **Auth, Keychain, & Secrets** | [`docs/architecture/security.md`](docs/architecture/security.md) |
| **Desktop React UI & Astryx** | [`docs/architecture/design-system.md`](docs/architecture/design-system.md) |
| **Logs, tracing, and observability** | [`docs/architecture/logging.md`](docs/architecture/logging.md) and [`.agents/skills/logs/SKILL.md`](.agents/skills/logs/SKILL.md) |
| **Metrics, usage data, and dashboards** | [`docs/architecture/metrics.md`](docs/architecture/metrics.md) and [`.agents/skills/metrics/SKILL.md`](.agents/skills/metrics/SKILL.md) |
| **Copy, UX recovery, error states** | [`docs/architecture/error-ux.md`](docs/architecture/error-ux.md) and [`.agents/skills/error-toast/SKILL.md`](.agents/skills/error-toast/SKILL.md) |
| **Verification gates & test suites** | [`docs/architecture/testing.md`](docs/architecture/testing.md) |
| **External research & benchmarks** | [`docs/research/README.md`](docs/research/README.md) |

## Standard Agent Skills (`.agents/skills/`)

Operational skills follow the open Agent Skills specification (catalog: [`.agents/skills/catalog.json`](.agents/skills/catalog.json)):
- **Cross-Service Blast Radius:** [`.agents/skills/cross-service-change/SKILL.md`](.agents/skills/cross-service-change/SKILL.md)
- **Interface Contract Change:** [`.agents/skills/contract-change/SKILL.md`](.agents/skills/contract-change/SKILL.md)
- **Runtime Debugging:** [`.agents/skills/debug-runtime/SKILL.md`](.agents/skills/debug-runtime/SKILL.md)
- **Desktop Architecture & Navigation:** [`.agents/skills/desktop-architecture/SKILL.md`](.agents/skills/desktop-architecture/SKILL.md)
- **Bug Fix Protocol:** [`.agents/skills/bug-fix/SKILL.md`](.agents/skills/bug-fix/SKILL.md)
- **Planned Feature Protocol:** [`.agents/skills/feature-development/SKILL.md`](.agents/skills/feature-development/SKILL.md)
- **Monolith Refactoring:** [`.agents/skills/refactoring-giant-files/SKILL.md`](.agents/skills/refactoring-giant-files/SKILL.md)
- **UI Design Skills (router and 44 component skills):** [`.agents/skills/ui-design-router/SKILL.md`](.agents/skills/ui-design-router/SKILL.md)
- **Fast Test Case Verify (parallel, nothing skipped):** [`.agents/skills/fast-test-case-verify/SKILL.md`](.agents/skills/fast-test-case-verify/SKILL.md)
- **Memory & Footprint Optimization:** [`.agents/skills/memory-optimization/SKILL.md`](.agents/skills/memory-optimization/SKILL.md)
- **Interactive Probing:** [`.agents/skills/node-repl-testing/SKILL.md`](.agents/skills/node-repl-testing/SKILL.md)
- **Isolated Desktop QA and WebKit Debugging:** [`.agents/skills/isolated-desktop-qa/SKILL.md`](.agents/skills/isolated-desktop-qa/SKILL.md)
- **Visual UI Preview QA:** [`.agents/skills/workspace-ui-preview/SKILL.md`](.agents/skills/workspace-ui-preview/SKILL.md)
- **Toast-Only Error Handling & Voice Recovery:** [`.agents/skills/error-toast/SKILL.md`](.agents/skills/error-toast/SKILL.md)
- **Structured Logging & Request Tracing (every feature, every language):** [`.agents/skills/logs/SKILL.md`](.agents/skills/logs/SKILL.md)
- **Metrics (every feature, every language):** [`.agents/skills/metrics/SKILL.md`](.agents/skills/metrics/SKILL.md)

## Specialist Subagents & Review Roles (`.claude/agents/`)

Delegate specialized reviews to specialist subagents when performing multi-file operations:
- `/architect`: Validate trust boundaries, modularity (<300L), and layer separation.
- `/tauri-reviewer`: Check Tauri IPC watchdogs (45s timeout), Rust panic safety, and memory concurrency.
- `/go-reviewer`: Check Go API gateway auth, context propagation, and SQL queries.
- `/integration-reviewer`: Audit blast radius against `docs/agent-context/dependency-map.md`.

## macOS Native Environment

Prepend to your shell environment when building or testing native Rust crates on macOS:
```bash
export PATH="$HOME/.cargo/bin:$PATH"
export LIBRARY_PATH="/Library/Developer/CommandLineTools/usr/lib/clang/21/lib/darwin:$LIBRARY_PATH"
```

## Master Verification Gates

Mandatory, and the only full-verification path (parallel, low priority, bounded, self-cleaning; follow `fast-test-case-verify`):

Don't run all of the test cases all at the same time while checking or testing the feature. Instead, run specific test cases that you actually changed, you have actually created, or the files that you have actually changed. This will actually save a lot of time.

```bash
bash scripts/agents/agent-verify                           # every gate, before Done
bash scripts/agents/agent-verify --only desktop-ui,core-test   # iterate on one subsystem
bash scripts/agents/agent-verify --with-build              # also the desktop release bundle check
```

Gates: logging-rust, metrics-rust, metrics-contract, line-budget, line-budget-test, agent-context, diff-check, core-typecheck, core-lint, core-protocol, core-test, desktop-lint, desktop-typecheck, desktop-ui, studio-lint, studio-typecheck, studio-test, video-typecheck, video-lint, video-vendor, video-test, media-swift-test, reliability-faults, go, tauri-fmt, tauri-test, tauri-clippy.
Do not hand-run the underlying commands in sequence. Add any new gate to `scripts/agents/agent-verify`.

Never label a task `Done` until `agent-verify` passes cleanly.
