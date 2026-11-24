# Desktop Subsystem (Tauri v2 + React Console UI)

Authoritative front-door contract for AI coding agents working within `apps/desktop/`.
Every file addition, modification, and test in this subsystem must respect this folder hierarchy and modularity standard.

Canonical repository architecture: [`docs/architecture/desktop.md`](../../docs/architecture/desktop.md).
Shared procedural skill: [`.agents/skills/desktop-architecture/SKILL.md`](../../.agents/skills/desktop-architecture/SKILL.md).

---

## 1. Subsystem Architecture & Trust Boundary

- **Host Architecture:** Tauri v2 shell orchestrating a privileged Rust host (`src-tauri/`) and an untrusted React 19 UI (`ui/`).
- **Trust Boundary:**
  - `ui/` runs in macOS **WKWebView (WebKit)**, not Chromium.
  - React UI must NEVER directly execute shell commands, touch disk paths without validation, or access the OS keychain / secrets.
  - All host interactions must use typed IPC clients in `ui/platform/tauri/` via `invokeFinite` (bounded by a 45s watchdog timer). Never use raw `invoke()`.
- **Supervised TypeScript Hosts:**
  - `harness_host`: Supervised coding harness runtime host and event normalizer.
  - `voice_input`: Supervised voice input runtime host, microphone capture, and `exec-audiod` bridge.
  - Studio host (`packages/studio/packages/host`): Headless Canvas document authority, Yjs sync, per-actor undo and screenshots; supervised by `src-tauri/src/studio/`. React retains a replica, never document or filesystem authority.

---

## 2. Directory Hierarchy & Folder Map

Every directory within `apps/desktop/` has an unambiguous, dedicated responsibility:

### 2.1 Frontend UI (`apps/desktop/ui/`)

```text
ui/
├── app/                  # Application bootstrap, console layout, shell chrome, and providers
│   ├── console/
│   │   ├── composition/  # Grid region layouts (ConsoleAppLayout, ConsoleSidebarRegion, etc.)
│   │   ├── lifecycle/    # Window lifecycle hooks (useFullscreenState, useConsoleReadySignal)
│   │   ├── model/        # Console route definitions (route.ts) and screen registry (pages.tsx)
│   │   ├── navigation/   # Navigation stack, history, and route guard providers
│   │   ├── providers/    # Console-level providers (ConsoleAuthRoot, OrganizationCadenceProvider)
│   │   ├── shell/        # TitleBar, ExecErrorBoundary, ExecRecovery, QuitConfirmation
│   │   ├── bootstrap.ts  # Console entry bootstrapping
│   │   └── client.tsx    # React root composition
│   └── providers/        # Universal providers (TauriClerkProvider, ClerkSessionBridge)
│
├── auth/                 # Standalone authentication window (auth.html, main.tsx, ProviderButton.tsx)
├── organization/         # Organization context, roles, and gating (OrganizationProvider, OrganizationGate)
│
├── platform/             # Host platform abstraction layer (isolates UI from raw Tauri APIs)
│   ├── tauri/            # Domain-specific typed IPC clients using invokeFinite (45s watchdog)
│   │   ├── projects/     # Project lifecycle (workspace.ts, starts.ts, operations.ts, picker.ts)
│   │   ├── terminal/     # PTY lifecycle and shell catalog (pty.ts, catalog.ts)
│   │   ├── harness/      # Harness IPC (conversations, artifacts, plans, sessions, tasks)
│   │   ├── files/        # File operations (entries.ts, content.ts, preview.ts, system.ts)
│   │   ├── git/          # Git workspace operations and contracts
│   │   ├── studio/       # Canvas projects, drafts, sync, media, generations, runs, fonts and file operations
│   │   └── client.ts     # Canonical invokeFinite wrapper
│   └── clerk/            # Native desktop Clerk auth bridges, sessions, appearances, and transports
│
├── entities/             # Cross-feature shared domain entities and state models
│   ├── workspace-tab/    # Tab data model, serialization (v1), limits, diff/chat/file/canvas tabs
│   ├── workspace/        # Workspace state, artifacts, documents, files, scaffold, storage
│   ├── agent-session/    # Shared agent session contracts and models
│   └── harness/          # Harness inventory, transcript integrity, ledger, lifecycle
│
├── features/             # 20 Domain-scoped feature modules (see section 2.2)
│
├── components/           # Shared presentation primitives, skeletons, icons, and generic UI hooks
│   ├── skeletons/        # Skeleton loading placeholders (primitives for plans, loops, settings)
│   ├── hooks/            # UI utility hooks (use-core-event.ts, use-service-health.ts)
│   ├── icons/            # Central icon catalog (workspace, navigation, documents)
│   ├── navigation-guard/ # Route change / page exit guards (useLeaveGuard)
│   └── Modal.tsx         # Shared accessible modal overlay
│
└── styles/               # Astryx design tokens, Tailwind v4 theme, and window CSS
    ├── index.css         # Single source of truth for semantic tokens, colors, radii, shadows
    ├── console.css       # Window root geometry, scrollbar styling, keyframes
    └── README.md         # Astryx token taxonomy and design system rules
```

#### Folder Responsibilities, Budgets & Invariants

| Folder | Responsibility | Line Budget | Strict Invariants & Anti-Patterns |
| :--- | :--- | :--- | :--- |
| **`ui/app/`** | Window composition, layout regions, routing, providers | `< 250 lines` | NO feature-specific business logic. Only root layout, shell chrome, and route switches. |
| **`ui/auth/`** | Standalone OAuth secondary sign-in window | `< 200 lines` | Separate HTML entry (`auth.html`). Never mix into main console tree. |
| **`ui/components/`** | Shared dumb presentational widgets, icons, skeletons | `< 150 lines` | PURE presentation. Zero domain models, zero feature imports. |
| **`ui/entities/`** | Cross-feature business models, schemas, and reducers | `< 100 lines` | PURE domain logic. Never import React or UI components here. |
| **`ui/features/`** | 20 domain-scoped user features (see 2.2) | `< 200 lines` | Must use `public.ts` (or narrow `*-public.ts` lazy barrels). Never deep-import another feature's internals. |
| **`ui/platform/`** | Host abstraction (Tauri typed IPC & Clerk auth) | `< 200 lines` | All Tauri IPC must use `invokeFinite` (45s watchdog). Never call raw `invoke()`. |
| **UI skills** | Read `.agents/skills/ui-design-router/SKILL.md` before any UI change | N/A | One skill per component, token, and rule. |
| **`ui/styles/`** | Astryx design tokens and window geometry CSS | N/A | Single source of truth. Never hardcode hex, raw `rgba()`, or arbitrary radii. |

### 2.2 Feature Modules (`apps/desktop/ui/features/`)

All 20 feature folders adhere to a strict internal structure:
- `public.ts`: Mandatory external barrel export (public API boundary). External modules MUST ONLY import through `public.ts` (or a narrow `*-public.ts` lazy barrel).
- `<slice>-public.ts`: Narrow lazy-entry barrel (for example `canvas-view-public.ts`, `editor-public.ts`, `model-picker-public.ts`) reserved for `React.lazy` and dynamic `import()` boundaries when `public.ts` is imported on cold boot and re-exporting heavy surfaces there would pull heavy vendor or WASM chunks into the eager module graph.
- `model/`: Pure domain logic, types, contracts, state reducers (NO UI/React imports).
- `api/` (or `api.ts`): Typed calls using `platform/tauri` clients.
- `runtime/` or `hooks/`: Custom React hooks (`use<Feature>State.ts`, `use<Feature>Runtime.ts`).
- `components/`: View presentation subcomponents (<200 lines each).
- `screens/`: Top-level page route screens (e.g., `PlansPage.tsx`).
- `workspace/`: Embedded workspace panels, rails, or strips (if applicable).
- `__tests__/`: Collocated Vitest unit tests (`*.test.ts`, `*.test.tsx`).

Feature list: `agent-sessions`, `agents`, `conversations`, `home`, `loops`, `memory`, `navigation`, `notifications`, `orchestration`, `organizations`, `plans`, `projects`, `reviews`, `settings`, `studio`, `tasks`, `terminal`, `usage`, `voice`, `workspace`.

Exec Canvas belongs to `ui/features/studio/`. Canvas tabs open in the right split; its chrome contains Layers, the Design Inspector and Inspector export. Pages, Code mode, Send code to chat and a separate Open canvas menu were removed by the approved chrome revision. A person-created canvas stays in `<exec>/drafts/<repository>/<thread>/canvases/<slug>/` until Save publishes it to `canvases/<slug>/` (wiring in `.exec/design/<slug>/`: committed `generations/`, ignored `local/`); an agent-created canvas is saved from creation. Use native project operations for publish/discard, never renderer paths. See [Canvas contracts, sections 11.11 and 11.12](../../planning/technical-prds/2026-10-06-exec-canvas/contracts.md#1111-unsaved-canvases-and-save-2026-10-11).

New canvas opens a draft immediately. The centered empty-canvas card offers Open Canvas beside Choose a preset; its finite saved-canvas picker uses the current project/worktree and preserves the original draft when it opens or reuses a saved tab on the right. The selected project identity and exact picker lifetime are rechecked before placement. Do not add a pre-create chooser, New-menu Open row, Files action or agent-event listener. See [Canvas contracts, section 11.13](../../planning/technical-prds/2026-10-06-exec-canvas/contracts.md#1113-open-saved-canvases-from-the-empty-draft-card-2026-10-11).

Canvas agent eligibility is owned by the native `CANVAS_HARNESS_SUPPORT` table: Claude Code, Codex, Copilot, Kimi Code, Grok Build, OpenCode, Command Code, Antigravity CLI and Pi. Installed/enabled agent and model checks still apply. Pi's Core-owned MCP client must verify the scoped catalog and its bundled extension must acknowledge tool registration before readiness. UI filtering never replaces native admission or the per-session MCP capability. See [Canvas contracts, section 12.5](../../planning/technical-prds/2026-10-06-exec-canvas/contracts.md#125-canvas-agent-availability-and-capability-privacy-s12).

### 2.3 Privileged Rust Host (`apps/desktop/src-tauri/`)

```text
src-tauri/
├── src/                  # Tauri host source and command handlers
│   ├── main.rs           # Entrypoint and existing window/voice helpers
│   ├── composition/      # Startup wiring and sole generated shell command handler
│   ├── daemon_supervisor/# Supervises background child daemons (pty, process, harness)
│   ├── operation/        # Async operation tracking, cancellation tokens, progress
│   ├── context/          # Active OS context detection (focused app, sensitive field guard)
│   ├── auth/             # Native OAuth browser callback handlers and session storage
│   ├── fs/               # Sandboxed filesystem operations, streaming, permission checks
│   ├── cloud_api/        # Secure HTTP gateway client communicating with backend
│   ├── harness_host/     # Supervised coding harness runtime host and protocol translator
│   ├── voice_input/      # Supervised voice input host, audio capture, exec-audiod bridge
│   ├── studio/           # Exec Canvas: Studio host supervision, project files, media, canvas_* MCP
│   ├── diagnostics/      # System health, telemetry, crash capture
│   ├── store.rs          # Embedded SQLite pool and migrations
│   ├── state.rs          # Shared Tauri managed state (Arc<RwLock<...>>)
│   └── integration_tests/# Rust integration tests and lifecycle fixtures
│
├── crates/               # Internal workspace crates
│   ├── exec-protocol/    # Wire protocols, message types, and schema generation
│   ├── exec-domain/      # Core domain models, invariants, and business entities
│   ├── exec-daemon/      # Standalone background daemon supervisor implementation
│   └── exec-fatal-record/# High-reliability panic logger and fatal crash recorder
│
├── capabilities/         # Tauri v2 capability configuration (default.json)
├── resources/            # Bundled sidecars and static assets (exec-harness)
├── binaries/             # Target precompiled binaries (execd)
└── icons/                # Platform app icons, tray assets, and manifests
```

### 2.4 Utilities
- `config/`: Desktop build and runtime configuration profiles.
- `scripts/`: Desktop build and maintenance automation scripts.

---

## 3. Where to Create New Files (Decision Tree)

Follow this routing tree when creating new files:

1. **New UI Feature:**
   - Directory: `ui/features/<feature-name>/`
   - Include: `public.ts`, `model/`, `api/`, `runtime/` or `hooks/`, `components/`, `__tests__/`.
2. **Adding to Existing UI Feature:**
   - Domain logic / types: `ui/features/<feature-name>/model/`
   - Custom hook / state: `ui/features/<feature-name>/runtime/` or `hooks/`
   - Presentation component: `ui/features/<feature-name>/components/`
   - Route screen: `ui/features/<feature-name>/screens/`
   - Unit test: `ui/features/<feature-name>/__tests__/`
3. **Cross-Feature Shared Domain Entity:**
   - Directory: `ui/entities/<entity-name>/model/`
4. **Shared UI Widget or Skeleton Primitive:**
   - Shared component: `ui/components/`
   - Loading skeleton: `ui/components/skeletons/`
   - Shared icon: `ui/components/icons/catalog/`
5. **Tauri IPC Command (Frontend):**
   - Directory: `ui/platform/tauri/<domain>/`
   - Always call `invokeFinite()` from `ui/platform/tauri/client.ts`.
6. **Rust Tauri Command (Backend):**
   - Implementation: `src-tauri/src/<domain>/`
   - Registration: Register in `src-tauri/src/composition/invoke.rs` via `tauri::generate_handler![...]`.
   - Protocol types: `src-tauri/crates/exec-protocol/`
7. **Tests:**
   - UI unit/component tests: `ui/**/__tests__/<name>.test.tsx` (runs with `npm run test:ui`).
   - Rust tests: `src-tauri/src/integration_tests/` or crate `tests/` (`cargo test`).

---

## 4. Modularity & File Size Budgets

Strictly adhere to [`docs/architecture/modularity.md`](../../docs/architecture/modularity.md):

- **< 300 lines (Healthy):** Mandatory target for all standard implementation files.
- **300 – 500 lines (Review):** Review for immediate decomposition. Extract custom hooks, subcomponents, or helper modules.
- **500 – 1,000 lines (Refactor Signal):** Strong refactoring signal. Do NOT append broad features.
- **1,000+ lines (Monolith Blocker):** Hard blocker. Must be decomposed before making modifications.

### Sizing Limits:
- Screen / Container: `< 250 lines`
- Child UI Component: `< 100 – 200 lines`
- Custom Hook: `< 200 lines`
- Model / Types: `< 100 lines`

---

## 5. Non-Negotiable Rules

1. **Design System:** Never use raw hex (`#fff`), raw `rgba()`, raw pixel shadows, or arbitrary border radii (`rounded-xl`). Use Astryx tokens (`rounded-card`, `rounded-sm`, `shadow-floating`, `shadow-panel`, `bg-card`, `text-card-foreground`).
2. **Error UX & Copy:** Never use internal jargon in user copy (`sidecar`, `bridge`, `IPC rejected`, `transport`, `handshake`). Never use em dashes (`—`); use a plain dash (`-`). See [`docs/architecture/error-ux.md`](../../docs/architecture/error-ux.md).
3. **Webview Engine:** WebKit WKWebView on macOS. For click/focus/hover debugging, activate [`.agents/skills/isolated-desktop-qa/SKILL.md`](../../.agents/skills/isolated-desktop-qa/SKILL.md).

---

## 6. Local Verification Gates

Before marking any task complete in `apps/desktop/`, run the one parallel gate runner (see `.agents/skills/fast-test-case-verify/SKILL.md`):

```bash
bash scripts/agents/agent-verify --only desktop-typecheck,desktop-ui,tauri-rust
```

While coding, run only the file you touch: `npm --prefix apps/desktop exec vitest -- run <file>`.
