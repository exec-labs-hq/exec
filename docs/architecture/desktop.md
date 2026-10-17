# Desktop Subsystem Architecture & Folder Structure

This rule is the authoritative architectural contract and folder hierarchy guide for the `apps/desktop/` subsystem.
Every coding agent building or modifying features within the desktop app must adhere to this structure and its invariants.

## 1. Subsystem Architecture Overview

The desktop application is built with **Tauri v2**, **React 19**, and the **Astryx design system**:

```text
apps/desktop/
├── ui/                 # React 19 Frontend (Untrusted UI Boundary)
├── src-tauri/          # Privileged Rust Desktop Host & Internal Crates
├── test/               # Desktop Integration Test Suite (Node.js test runner)
├── config/             # Desktop Build and Runtime Profiles
└── scripts/            # Subsystem Automation Scripts
```

### Trust Boundary & Host Model
- **Privileged Host (`src-tauri/`):** Rust process owning window management, native menus, global hotkeys, SQLite storage, OS keychain, and process supervision.
- **Untrusted UI (`ui/`):** WebKit WKWebView (macOS) rendering React 19 UI. UI code must NEVER directly execute shell commands, touch disk paths without validation, or read secrets.
- **IPC Watchdog:** All Tauri command invocations must route through `ui/platform/tauri/client.ts` using `invokeFinite()`, enforced by a 45-second watchdog timer.
- **Supervised Hosts:** Rust supervises three TypeScript background hosts:
  1. `harness_host`: Translates coding harness protocols and streams normalized conversation events.
  2. `voice_input`: Captures microphone input, streams audio to `exec-audiod`, and handles transcription.
  3. Studio host (`packages/studio/packages/host`): Owns Canvas ProjectDocs, Yjs synchronization, per-actor undo, canonical project saves and headless rendering. Rust supervises it through `src-tauri/src/studio/`; React renders a replica.

---

## 2. Directory Hierarchy & Folder Reference

### 2.1 `ui/` — Frontend Application Root

```text
ui/
├── app/                # Root Application Orchestration & Console Shell
├── auth/               # Dedicated Standalone Authentication Window
├── organization/       # Tenancy Context, Organization Gating & Roles
├── platform/           # Host Platform Abstraction Layer (Tauri IPC & Clerk)
├── entities/           # Cross-Feature Shared Domain Entities & State Models
├── features/           # 20 Domain-Scoped Feature Modules
├── components/         # Reusable Presentation Components, Skeletons & Icons
├── styles/             # Astryx Tokens, Tailwind v4 Theme & Window Styles
├── console.html        # HTML Entry Template for Exec Console
└── vite-env.d.ts       # Vite & TypeScript Environment Declarations
```

#### Detailed `ui/` Subdirectories:

| Directory | Scope & Purpose | Typical Contents |
| :--- | :--- | :--- |
| `ui/app/` | Root app orchestration, console shell, and providers. | Providers, console composition, shell chrome, lifecycle hooks, routing model. |
| `ui/app/console/shell/` | Window-level shell chrome, recovery, error boundaries. | `ConsoleTitleBar.tsx`, `ExecErrorBoundary.tsx`, `ExecRecovery.tsx`, `QuitConfirmation.tsx`, `SystemStatusBanners.tsx`. |
| `ui/app/console/composition/` | Grid regions and visual layout coordinators. | `ConsoleAppLayout.tsx`, `ConsoleSidebarRegion.tsx`, `ConsoleMainRegion.tsx`, `ConsoleRightPanelRegion.tsx`, `ConsoleComposerRegion.tsx`. |
| `ui/app/console/lifecycle/` | Window state and boot lifecycle hooks. | `useFullscreenState.ts`, `useConsoleReadySignal.ts`. |
| `ui/app/console/navigation/` | Navigation stack, history, and route guards. | `useConsoleNavigation.ts`, `NavigationGuardProvider.tsx`, `history.ts`. |
| `ui/app/console/model/` | Route definitions, page mapping, and workspace state. | `route.ts`, `pages.tsx`, `workspace.ts`. |
| `ui/app/console/providers/` | Console-level React providers. | `ConsoleAuthRoot.tsx`, `OrganizationCadenceProvider.tsx`, `ReloadOnAuthSessionChange.tsx`. |
| `ui/app/providers/` | Universal application providers. | `TauriClerkProvider.tsx`, `ClerkSessionBridge.tsx`. |
| `ui/auth/` | Standalone sign-in window entrypoint (`auth.html`). | `main.tsx`, `index.html`, `ProviderButton.tsx`. |
| `ui/organization/` | Workspace organization context and role access gating. | `OrganizationProvider.tsx`, `OrganizationGate.tsx`, `types.ts`, `index.ts`. |
| `ui/platform/tauri/` | Typed domain clients wrapping Tauri IPC via `invokeFinite`. | Submodules: `projects/`, `terminal/`, `harness/`, `files/`, `git/`, `studio/` (Canvas projects, drafts, sync, media, generations and runs), and root domain clients (`auth.ts`, `voice.ts`, `window.ts`, `client.ts`). |
| `ui/platform/clerk/` | Desktop Clerk authentication bridges and session transport. | `clerk-desktop-bridge.ts`, `clerk-native-session.ts`, `clerk-oauth.ts`, `clerk-fapi-transport.ts`. |
| `ui/entities/` | Cross-cutting domain entity models shared across multiple features. | `workspace-tab/` (tab models & serialization), `workspace/` (state, documents, files), `agent-session/` (contracts), `harness/` (ledger, inventory). |
| `ui/components/` | Shared, domain-agnostic UI presentation primitives. | `ExecWordmark.tsx`, `LoadingIndicator.tsx`, `AppTheme.tsx`, `Modal.tsx`, `ModeToggle.tsx`. |
| `ui/components/skeletons/` | Skeleton loading placeholder atoms and feature presets. | `atoms.tsx`, `lists.tsx`, `transcript.tsx`, `plans.tsx`, `settings.tsx`. |
| `ui/components/hooks/` | Low-level UI utility hooks. | `use-core-event.ts`, `use-service-health.ts`, `use-app-state.ts`, `paint.ts`, `once.ts`. |
| `ui/components/icons/` | Central icon catalog and semantic icon groupings. | `catalog/workspace.ts`, `catalog/navigation.ts`, `catalog/documents.ts`, `public.ts`. |
| `ui/components/navigation-guard/` | Guard against leaving routes or closing tabs with dirty state. | `useLeaveGuard.ts`, `NavigationGuardContext.ts`. |
| `ui/styles/` | Astryx design tokens, Tailwind theme, and window CSS. | `index.css` (canonical tokens), `console.css` (shell geometry), `README.md`. |

---

### 2.2 `ui/features/` — Domain Feature Modules

Each of the 20 feature folders follows a strict internal modular pattern:

```text
ui/features/<feature-name>/
├── public.ts           # Mandatory external barrel export (public API boundary)
├── model/              # Pure domain logic, types, contracts, state reducers (NO UI/React)
├── api/ (or api.ts)    # Typed Tauri IPC or cloud network service calls
├── runtime/ or hooks/  # Custom React hooks managing effects, event buses, state
├── components/         # Presentation UI subcomponents (<200 lines each)
├── screens/            # Full-page route views (if feature has a dedicated route)
├── workspace/          # Workspace integration panels, rails, or strips (if applicable)
└── __tests__/          # Collocated Vitest unit tests (*.test.ts, *.test.tsx)
```

#### Feature Catalog:
1. **`agent-sessions/`**: Multi-agent sessions, inspection drawer, session details, and timeline.
2. **`agents/`**: Agent catalog, model options, vendor capabilities, and profile definitions.
3. **`conversations/`**: Chat transcript, streaming markdown bubbles, composer (`ComposerInput`, `ComposerAttachments`, `ComposerCommandPalette`), and prompt targets.
4. **`home/`**: Main dashboard screen, recent worktrees, stats, and quick-start actions.
5. **`loops/`**: Loops: goal, schedule, plan setting, runs until the goal is achieved.
6. **`memory/`**: Memory notes, search, and the per-project memory surface.
7. **`navigation/`**: Left navigation sidebar, command palette (`⌘K`), and quick switcher.
8. **`notifications/`**: System notification panel, alert feed, and status indicators.
9. **`orchestration/`**: Multi-agent delegation, team assignment, and runtime progress trackers.
10. **`organizations/`**: Org switcher, team membership, invitations, and role management.
11. **`plans/`**: Plan board, plan modal, plan files, reviews tab. Reads `.exec/plans`. Never touches loops.
12. **`projects/`**: Project folder picker, workspace initializer, and project deletion safeguards.
13. **`reviews/`**: Code review workspace, findings list, Monaco diff decorations, and reviewer picker.
14. **`settings/`**: Application settings (general, terminal, agents, skills, appearance, orchestration).
15. **`studio/`**: Exec Canvas. The canvas tab (`CanvasView`, Layers, Design Inspector and Inspector export), the replica session and bounded media hydration runtime, the Canvas agent and composer context. The design engine lives in `packages/studio` (forked OpenPencil, headless host); privileged project, media and MCP work lives in `src-tauri/src/studio`. See [Exec Canvas feature](../../planning/features/2026-10-06-exec-canvas.md).
16. **`tasks/`**: Harness tasks breakdown, task execution status, and completion summaries.
17. **`terminal/`**: Integrated PTY terminal pane, xterm.js instance, terminal tabs, shell manager.
18. **`usage/`**: Token usage breakdown, cost estimator, and usage summary modal.
19. **`voice/`**: Push-to-talk voice button, waveform visualizer, audio feedback sounds, voice states.
20. **`workspace/`**: Core workspace layout, file tree, file search, tab manager, document viewers (markdown, code, diff, pdf), changes rail, and split viewports.

Canvas tabs open in the right split beside chat. The approved chrome revision removed Pages, Code mode, Send code to chat and the separate Open canvas menu; Layers and the Design Inspector follow Astryx tokens in both themes. A person-created canvas stays in `<exec>/drafts/<repository>/<thread>/canvases/<slug>/` outside the checkout until Save closes/unloads it and publishes it to `canvases/<slug>/`. Exec's wiring for a canvas sits apart in `.exec/design/<slug>/` of the same root: committed `generations/` image history, one file per finished request, and an ignored machine-only `local/` folder. Agents create saved projects directly. Native derives both roots and validates project identity; the UI never supplies a filesystem path. See [Canvas contracts, draft and chrome revisions](../../planning/technical-prds/2026-10-06-exec-canvas/contracts.md#1111-unsaved-canvases-and-save-2026-10-11).

The existing empty-canvas card opens a transient saved-canvas picker through finite `studio_project_list`. It captures the current surface session, project identity and thread. Explicit selection re-lists and verifies that identity and picker lifetime before reusing/opening a tab on the right, preserving the original draft. Console passes the existing Studio command through public callback ports; listing adds no replica, registry, background listener or filesystem authority. See [Canvas contracts, saved opening](../../planning/technical-prds/2026-10-06-exec-canvas/contracts.md#1113-open-saved-canvases-from-the-empty-draft-card-2026-10-11).

Scoped Canvas turns reuse the workspace composer and operation strip. Native owns one run slot per canvas, admission and a session-issued MCP capability. The single `CANVAS_HARNESS_SUPPORT` table admits eight non-Pi harnesses; installed/enabled agent and model checks still apply. Pi remains ordinary-chat only. Generation goes through the authenticated Go `internal/media` API and OpenRouter, then native installs bytes through the Studio host. See [Canvas contracts, agent eligibility](../../planning/technical-prds/2026-10-06-exec-canvas/contracts.md#125-canvas-agent-availability-and-capability-privacy-s12).

---

### 2.3 `src-tauri/` — Privileged Rust Desktop Host

```text
src-tauri/
├── src/                # Tauri Host Source & Subsystem Modules
├── crates/             # Internal Rust Workspace Crates
├── capabilities/       # Tauri v2 Capability Declarations (default.json)
├── resources/          # Bundled Sidecars & Static Runtimes (e.g., exec-harness)
├── binaries/           # Target-Specific Precompiled Binaries (execctl, execd)
├── icons/              # Platform App Icons, Favicons, and Tray Assets
├── Cargo.toml          # Workspace & Subsystem Cargo Manifest
└── tauri.conf.json     # Tauri v2 Configuration (Windows, Security, Permissions)
```

#### Detailed `src-tauri/src/` Modules:
- `main.rs`: Entrypoint and existing window, tray and voice helpers.
- `composition/`: Startup/lifecycle wiring and the sole `tauri::generate_handler![...]` shell registration source in `invoke.rs`.
- `daemon_supervisor/`: Supervises background child processes (`pty`, `process`, `credentials`, `effects`, `harness`, `routing`).
- `operation/` & `operation.rs`: Async operation tracking, cancellation tokens, and progress sinks.
- `context/`: Active OS context detection (`focused_app.rs`, `sensitive_field_guard.rs`).
- `auth/`: Native OAuth browser callback handler and secure session management.
- `fs/`: Sandboxed filesystem operations, file tree scanning, and permission validation.
- `cloud_api/`: Secure HTTP gateway client communicating with the cloud backend.
- `harness_host/`: Coding harness host supervisor and protocol bridge.
- `voice_input/`: Voice input host supervisor, audio bridge, and protocol negotiation.
- `studio/`: Exec Canvas shell side. Supervises the Studio host child, derives saved/draft roots, validates publication/discard, owns project/media/export/MCP (`canvas_*`) authority, and serves `exec-studio://` media.
- `diagnostics/`: System telemetry, crash capture, and health diagnostics.
- `doc/`: File type classification, protocol capability detection, and document parsing.
- `hotkey/`: Global keyboard shortcut listeners (e.g., Fn key, global voice triggers).
- `store.rs`: Embedded SQLite connection pool and schema migrations.
- `state.rs`: Shared Tauri managed state (`Arc<RwLock<...>>`).
- `ipc.rs`: Typed command registration helpers and IPC response wrappers.
- `reliability.rs`: Heartbeat monitoring, crash detection, and recovery.
- `permissions.rs`: Security path verification and capability checks.
- `workspace_paths.rs`: Path sanitization and workspace canonicalization.
- `event_sink.rs`: Event emitter pushing typed events to WKWebView.
- `integration_tests/`: Rust integration tests for harness task lifecycles and fixtures.

#### Internal Crates (`src-tauri/crates/`):
- `exec-protocol`: Wire format protocols, message types, and schema generation.
- `exec-domain`: Core domain models, invariants, and business entities.
- `exec-daemon`: Standalone background daemon supervisor implementation.
- `exec-cli`: CLI utility crate (`execctl`) for controlling the desktop runtime.
- `exec-fatal-record`: High-reliability panic logger and fatal crash recorder.

---

### 2.4 `config/` and `scripts/`

- **`config/`**: Reserved for desktop build, environment, and packaging configuration profiles.
- **`scripts/`**: Reserved for desktop development and build automation scripts.

---

## 3. Where to Create New Files (Agent Decision Tree)

When building a new feature or modifying desktop code, follow this strict decision tree:

```text
Are you adding...
│
├── A New UI Feature?
│   └── Create: apps/desktop/ui/features/<feature-name>/
│       ├── public.ts             # Required barrel export
│       ├── model/                # Pure types, contracts, domain logic
│       ├── api/ (or api.ts)      # IPC calls to platform/tauri
│       ├── runtime/ or hooks/    # Custom React hooks (use<Feature>State.ts)
│       ├── components/           # UI subcomponents (<200 lines each)
│       ├── screens/              # Route screen (if top-level page)
│       └── __tests__/            # Collocated Vitest tests
│
├── Code to an Existing UI Feature?
│   ├── Pure domain logic, types, or validation  ──> ui/features/<feature-name>/model/
│   ├── Custom hook or state subscription        ──> ui/features/<feature-name>/runtime/ or hooks/
│   ├── Visual presentation component            ──> ui/features/<feature-name>/components/
│   └── Unit test                                ──> ui/features/<feature-name>/__tests__/
│
├── Cross-Feature Shared Domain Model?
│   └── Create in: ui/entities/<entity-name>/model/
│
├── Reusable Presentation Primitive or Utility?
│   ├── Reusable button, modal, toggle           ──> ui/components/
│   ├── Skeleton loading placeholder             ──> ui/components/skeletons/
│   ├── Shared icon glyph                        ──> ui/components/icons/catalog/
│   └── Generic UI hook                          ──> ui/components/hooks/
│
├── Tauri IPC Endpoint (Frontend Client)?
│   └── Create/extend: ui/platform/tauri/<domain>/ (e.g. projects/, terminal/, harness/)
│       └── MUST call invokeFinite() with 45s watchdog from client.ts
│
├── Rust Tauri Command or Host Feature?
│   ├── New IPC command implementation           ──> src-tauri/src/<domain>/
│   ├── Command registration                     ──> Register in src-tauri/src/composition/invoke.rs
│   ├── Protocol DTO or serialized message       ──> src-tauri/crates/exec-protocol/
│   └── Domain invariant or core business model  ──> src-tauri/crates/exec-domain/
│
└── Tests?
    ├── UI unit/component test                   ──> ui/**/__tests__/<name>.test.tsx (Vitest)
    ├── Platform/IPC client test                 ──> ui/platform/tauri/**/__tests__/<name>.test.ts (Vitest)
    └── Rust unit/integration test               ──> src-tauri/src/integration_tests/ or crate tests/
```

---

## 4. Modularity & File Size Budgets

Strict adherence to [`docs/architecture/modularity.md`](modularity.md) is mandatory across all desktop code:

| File Size | Tier | Mandatory Action |
| :--- | :--- | :--- |
| **< 300 lines** | **Healthy** | **Target size for all standard files**. Every newly created file must stay below this threshold. |
| **300 – 500 lines** | **Review** | Review for immediate decomposition. Extract custom hooks, subcomponents, or helper modules. |
| **500 – 1,000 lines** | **Refactor Signal** | Strong decomposition signal. Do NOT append broad features to files in this tier. |
| **1,000+ lines** | **Monolith Blocker** | **Hard blocker**. Must be decomposed into directory modules before making modifications. |

### Component Decomposition Checklist:
- **Container / Screen:** `< 250 lines`. Renders layout, delegates logic to custom hooks, delegates sections to child components.
- **Child Components:** `< 100 – 200 lines`. Focus on a single visual section (e.g., `<Feature>Header.tsx`, `<Feature>Row.tsx`).
- **Custom Hook:** `< 200 lines`. Owns state, event subscriptions, and mutations (`use<Feature>State.ts`).
- **Domain Model / Types:** `< 100 lines`. Contains type definitions, validation schemas, and pure functions.

---

## 5. Architectural Invariants

1. **Security by Construction:**
   - React UI is untrusted; Rust host is privileged.
   - UI must NEVER spawn child processes directly.
   - UI must NEVER access filesystem or OS keychain directly.
   - Never store secrets or API keys in `VITE_*` bundles.
2. **Design System & UI Tokens:**
   - Follow Astryx design tokens ([`docs/architecture/design-system.md`](design-system.md) and `ui/styles/index.css`).
   - NEVER use raw hex colors (`#ffffff`), raw `rgba()`, raw pixel shadows, or arbitrary border radii (`rounded-xl`, `rounded-md`).
   - ALWAYS use Astryx tokens: `rounded-card`, `rounded-sm`, `shadow-floating`, `shadow-panel`, `bg-card`, `text-card-foreground`, `border-border`.
3. **Copy & Error UX:**
   - Strictly adhere to [`docs/architecture/error-ux.md`](error-ux.md).
   - FORBIDDEN terms in UI copy: `sidecar`, `bridge`, `IPC rejected`, `transport`, `local service`, `handshake`.
   - NEVER use em dash (`—`); use a plain dash (`-`).
4. **macOS WebKit Runtime:**
   - Webview is WKWebView, not Chromium.
   - If UI click, hover, or focus interactions work in browser but fail in desktop, activate [`.agents/skills/isolated-desktop-qa/SKILL.md`](../../.agents/skills/isolated-desktop-qa/SKILL.md).

---

## 6. Subsystem Verification Gates

Before marking any task complete, use the repository's parallel verification runner and follow [fast-test-case-verify](../../.agents/skills/fast-test-case-verify/SKILL.md):

```bash
bash scripts/agents/agent-verify
# A scoped verification pass when needed:
bash scripts/agents/agent-verify --only desktop-typecheck,desktop-ui,tauri-fmt,tauri-test,tauri-clippy
```

While coding, run only the test file being changed. A scoped pass does not replace the full runner before Done. Exec Canvas also requires the standalone Studio tests and slice-specific evidence recorded in its technical PRD; browser fixtures do not establish native WKWebView acceptance.
