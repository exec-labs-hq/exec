# ![Exec](apps/desktop/src-tauri/icons/128x128.png)

> **The AI-first native desktop workspace for external coding harnesses and collaborative software engineering.**

Exec provides a unified, production-grade native desktop surface (the **Exec Console**) for developers working with autonomous coding agents. Instead of reimplementing coding harness loops, Exec bridges vendor harnesses into one cohesive desktop environment featuring multi-checkout Git worktrees, high-performance PTY terminals, streaming multi-agent conversations, push-to-talk voice input, persistent two-tier local memory, visual design canvases, interactive HTML artifacts, autonomous loop pursuits, and consensus AI code reviews.

---

## Table of Contents

- [Core Philosophy & Architecture Overview](#core-philosophy--architecture-overview)
  - [High-Level System Topology](#high-level-system-topology)
  - [Subsystem Catalog & Boundaries](#subsystem-catalog--boundaries)
  - [Security by Construction & Trust Model](#security-by-construction--trust-model)
- [Subsystems Deep Dive](#subsystems-deep-dive)
  - [1. Desktop Application (`apps/desktop/`)](#1-desktop-application-appsdesktop)
  - [2. Core TypeScript Runtime (`packages/core/`)](#2-core-typescript-runtime-packagescore)
  - [3. Native Audio Engine (`packages/engine/` - `exec-audiod`)](#3-native-audio-engine-packagesengine---exec-audiod)
  - [4. Exec Canvas & Design Studio (`packages/studio/`)](#4-exec-canvas--design-studio-packagesstudio)
  - [5. Authoritative Local Memory (`apps/desktop/src-tauri/crates/exec-memoryd`)](#5-authoritative-local-memory-appsdesktopsrc-tauricratesexec-memoryd)
  - [6. Cloud API Gateway (`services/api/`)](#6-cloud-api-gateway-servicesapi)
  - [7. Internal Rust Crates & Developer CLI](#7-internal-rust-crates--developer-cli)
- [Comprehensive Feature Guide](#comprehensive-feature-guide)
  - [Conversations & Composer](#conversations--composer)
  - [Workspace & Document Viewers](#workspace--document-viewers)
  - [Exec Canvas (Design Studio)](#exec-canvas-design-studio)
  - [Exec Artifacts](#exec-artifacts)
  - [Plans & Plan Board](#plans--plan-board)
  - [Autonomous Loops](#autonomous-loops)
  - [Two-Tier Persistent Memory](#two-tier-persistent-memory)
  - [Multi-Harness AI Code Reviews](#multi-harness-ai-code-reviews)
  - [Integrated Terminal (PTY)](#integrated-terminal-pty)
  - [Multi-Agent Orchestration & Teams](#multi-agent-orchestration--teams)
  - [Built-in Browser & Computer Use Automation](#built-in-browser--computer-use-automation)
  - [Push-to-Talk Voice Input](#push-to-talk-voice-input)
  - [Projects & Git Worktrees](#projects--git-worktrees)
  - [Telemetry, Usage & Cloud Tenancy](#telemetry-usage--cloud-tenancy)
- [Agent Tools & Model Context Protocol (MCP)](#agent-tools--model-context-protocol-mcp)
  - [MCP Topology & Architecture](#mcp-topology--architecture)
  - [Curated MCP Tool Catalog](#curated-mcp-tool-catalog)
  - [Harness Delivery & Integration Matrix](#harness-delivery--integration-matrix)
- [End-to-End Architectural Pipelines](#end-to-end-architectural-pipelines)
  - [Turn Settlement & Event Normalization Pipeline](#turn-settlement--event-normalization-pipeline)
  - [Voice Input & Audio Processing Pipeline](#voice-input--audio-processing-pipeline)
  - [Exec Canvas Visual Design Pipeline](#exec-canvas-visual-design-pipeline)
  - [Autonomous Loop Pursuit Lifecycle](#autonomous-loop-pursuit-lifecycle)
- [Repository Structure & Subsystem Map](#repository-structure--subsystem-map)
- [Astryx Design System](#astryx-design-system)
- [Local Development & Operational Workflows](#local-development--operational-workflows)
  - [Prerequisites & Native Toolchain](#prerequisites--native-toolchain)
  - [Quickstart Development Commands](#quickstart-development-commands)
  - [Database Operations & Snapshot Inspection](#database-operations--snapshot-inspection)
  - [Isolated Desktop QA on macOS](#isolated-desktop-qa-on-macos)
  - [Packaging & Distribution](#packaging--distribution)
  - [Releasing & Auto-Updates](#releasing--auto-updates)
- [Master Verification Gates](#master-verification-gates)

---

## Core Philosophy & Architecture Overview

Modern AI software development relies on specialized external coding harnesses (Claude Code, OpenAI Codex, Pi, OpenCode, Antigravity CLI, GitHub Copilot, Grok Build, Kimi Code, and custom agent packs). Each harness features unique transport mechanisms, internal models, and CLI workflows.

Exec operates as an orchestrating workspace that surrounds these engines with a unified developer experience without altering their core loops:
1. **Never Reimplement the Agent Loop:** External coding engines maintain their native autonomy and update cycles.
2. **Untrusted Frontend Boundary:** The user interface runs in a sandboxed WebKit environment (`WKWebView` on macOS) without direct filesystem, raw network socket, or process-spawning capabilities.
3. **Privileged Host Authority:** A secure Rust shell supervises child processes, enforces operational timeouts, gates OS keychain credentials, and manages durable transaction ledgers in SQLite.
4. **Normalized Event Surface:** Disparate vendor protocols are parsed into strongly typed, uniform Exec event streams.

### High-Level System Topology

```mermaid
flowchart TD
    subgraph UI ["Exec Console (apps/desktop/ui)"]
        React["React 19 Frontend\n(Astryx Design Tokens, Tailwind v4, WebKit WKWebView)"]
    end

    subgraph DesktopHost ["Desktop Shell (apps/desktop/src-tauri)"]
        Tauri["Tauri v2 Host (Rust 2021)"]
        Domain["exec-domain (Ledger, Domain Models, Event Bus)"]
        Daemon["exec-daemon (Process Supervisor & Coordinator)"]
        MCPHub["exec-mcp-hub (MCP Session Admission & Deadlines)"]
        SQLite[("Embedded SQLite (exec.db)\nFull Durability, WAL Mode")]
        Keychain[("macOS Keychain\nSecrets, Harness Keys & OAuth")]
    end

    subgraph Supervised ["Supervised Background Hosts"]
        HarnessHost["Harness Host (Node.js - packages/core)\nVendor Adapters, Event Normalizer & Codecs"]
        VoiceHost["Voice Input Host (Node.js - packages/core)\nCapture, Prompt Engineering & Speech Session"]
        Memoryd["exec-memoryd (Rust Sub-daemon)\nNote Validation, Recovery & FTS5 BM25 Engine"]
        StudioHost["Studio Host (Node.js - packages/studio)\nHeadless CanvasKit, Yjs Sync, Undo Authority"]
    end

    subgraph NativeEngine ["Native Audio Engine (packages/engine)"]
        Audiod["exec-audiod (Rust Engine Daemon)\nAEC, VAD, Ring Buffers & Resampling"]
    end

    subgraph Cloud ["Cloud Gateway (services/api)"]
        GoAPI["Go 1.25 API Gateway\nChi Router, Clerk Auth Middleware"]
        PG[("PostgreSQL (pgvector)\nUsers, Metering & Telemetry")]
        MediaAPI["Media & Inference Service\nOpenRouter Image & LLM Gateway"]
    end

    subgraph ExternalAgents ["External Coding Harnesses"]
        Agents["Claude Code | Codex | Pi | OpenCode\nAntigravity CLI | Copilot | Grok | Kimi"]
    end

    React <-->|"Typed IPC & Events (invokeFinite 45s Watchdog)"| Tauri
    Tauri <--> Domain
    Tauri <--> Daemon
    Tauri <--> SQLite
    Tauri <--> Keychain
    Daemon -->|"Child Process Pipe"| HarnessHost
    Daemon -->|"Child Process Pipe"| VoiceHost
    Daemon -->|"Unix Domain Socket"| Memoryd
    Daemon -->|"Child Process Pipe"| StudioHost
    VoiceHost <-->|"Unix Domain Socket / stdio"| Audiod
    HarnessHost <-->|"NDJSON / JSON-RPC / ACP"| Agents
    Agents <-->|"stdio (exec-mcp stub)"| MCPHub
    MCPHub <-->|"Provider Dispatch"| Tauri
    Tauri <-->|"HTTPS / WebSocket"| GoAPI
    GoAPI <--> PG
    GoAPI <--> MediaAPI
```

### Subsystem Catalog & Boundaries

| Subsystem | Directory | Language / Runtime | Primary Architectural Responsibility |
| :--- | :--- | :--- | :--- |
| **Desktop Console** | `apps/desktop/ui/` | TypeScript, React 19, Tailwind v4 | Presentational UI surface, multi-panel layout, Astryx design tokens, tabs, and streaming conversations. |
| **Desktop Host** | `apps/desktop/src-tauri/` | Rust 2021, Tauri v2 | Privileged OS security boundary, window management, Keychain access, SQLite persistence, process lifecycle supervision. |
| **Core TS Runtime** | `packages/core/` | TypeScript, Node.js | Harness Host adapter engine, vendor protocol translators, Voice Input Host coordination, schema codecs. |
| **Audio Engine** | `packages/engine/` | Rust (`exec-audiod`) | Low-latency audio pipeline, Acoustic Echo Cancellation (AEC), Voice Activity Detection (VAD), circular ring buffers. |
| **Exec Canvas** | `packages/studio/` | TypeScript, Node.js, CanvasKit | Standalone design engine (OpenPencil fork), headless host, Yjs document sync, Design JSX, Tailwind emitter, `.pen`/`.fig` formats. |
| **Memory Daemon** | `apps/desktop/src-tauri/crates/exec-memoryd/` | Rust (`exec-memoryd`) | File-authoritative note storage (`~/exec/memory/personal/`, `.exec/memory/`), disposable SQLite FTS5 BM25 search corpus. |
| **Cloud API Gateway** | `services/api/` | Go 1.25, Chi, pgx | Clerk user authentication, OpenRouter inference gateway, media generation, billing ledger. |
| **Runtime Diagnostics**| `packages/runtime-diagnostics/`| Rust | Async-independent crash recording, memory tracing, fatal failure dumps, heartbeat diagnostics. |

### Security by Construction & Trust Model

Exec applies a strict 7-stage data pipeline across all layers:
`Input -> Validation -> Authorization -> Business Logic -> Data Access -> External Systems -> Output`

- **Renderer Isolation:** The React frontend runs inside WebKit (`WKWebView`). It has no direct access to filesystem paths, Node.js APIs, or shell execution primitives.
- **Bounded IPC Watchdog:** Every desktop IPC call routes through `ui/platform/tauri/client.ts` via `invokeFinite()`, bounded by an immutable 45-second watchdog timer.
- **Credential Quarantine:** Secrets, API keys, and harness tokens are held exclusively in the macOS Keychain or server-side environment variables. Secrets are never exposed to `VITE_*` frontend bundles or logged to disk.
- **No Unsanitized Execution:** Shell commands use discrete argument arrays (`execFile` style). Dynamic execution (`sh -c`) is prohibited across all codebases.
- **Number Kind Invariant:** All serialization layers preserve integer precision during roundtrips between TypeScript, Rust, and Go without silent coercion to floating-point numbers.

---

## Subsystems Deep Dive

### 1. Desktop Application (`apps/desktop/`)

The desktop application integrates an untrusted React 19 UI with a privileged Tauri v2 Rust shell.

- **Frontend Structure (`ui/`):**
  - `app/`: Shell composition, top-level providers, route registration (`model/route.ts`), window chrome (`ConsoleTitleBar`, `ExecErrorBoundary`, `QuitConfirmation`).
  - `auth/`: Standalone secondary window (`auth.html`) dedicated to Clerk OAuth flows, preventing OAuth redirects from disrupting active coding sessions.
  - `platform/`: Platform drivers isolating React from raw operating-system interfaces:
    - `tauri/`: Domain-specific typed IPC modules (`projects/`, `terminal/`, `harness/`, `files/`, `git/`, `studio/`).
    - `clerk/`: Desktop Clerk authentication bridges and session refresh handlers.
  - `entities/`: Shared domain models and reducers (`workspace`, `workspace-tab`, `agent-session`, `harness`).
  - `components/`: Presentation-only components, loading skeletons, modal overlays, and central icon catalog.
  - `features/`: 21 modular, domain-scoped user features (see [Comprehensive Feature Guide](#comprehensive-feature-guide)).
  - `styles/`: Astryx design tokens (`index.css`), console window geometry, and scrollbar styling (`console.css`).

- **Privileged Host (`src-tauri/`):**
  - Supervised child process management (`daemon_supervisor/`).
  - Async operation tracking with cancellation tokens (`operation/`).
  - Context detection: active window monitoring and sensitive field protection (`context/`).
  - Embedded SQLite database connection pool and schema migrations (`store.rs`).
  - Sandboxed filesystem scanning and path canonicalization (`fs/`, `workspace_paths.rs`).

### 2. Core TypeScript Runtime (`packages/core/`)

The headless brain powering harness abstraction and voice transport:

- **Harness Host (`src/harness-host/`):**
  - Adapter registry (`registry.ts`) discovering and initializing vendor coding adapters.
  - Multi-vendor adapter packs:
    - `claude_code`: Anthropic Claude Code CLI adapter.
    - `codex`: OpenAI Codex adapter.
    - `pi`: Pi harness with SDK-level MCP tools and control channels.
    - `opencode`: OpenCode CLI and JSON-RPC adapter.
    - `antigravity_cli`: Google Antigravity CLI integration.
    - `copilot`, `grok_build`, `kimi_code`, `process_batch`: ACP and vendor-specific protocol adapters.
  - Transport Layer (`src/harness-host/transport/`): JSON-RPC 2.0 (`jsonRpc.ts`), line-delimited JSON-RPC (`jsonlRpc.ts`), Anthropic Client Protocol (`acp.ts`), and child process stdio channels.
  - Normalized Event Engine: parses fragmented vendor outputs into universal `RuntimeEvent` streams (text chunks, tool calls, approvals, reasoning traces, completions).
  - Outbound Arbiter & Turn Settlement: guarantees single-settlement semantics for each conversation turn.
  - Repository Command Guard (`planPolicy.ts`): enforces safe read/write boundaries for executing agent commands.

- **Voice Input Host (`src/voice-input/`):**
  - Realtime speech session manager coordinating microphone capture and streaming transcription.
  - Ephemeral token minting via the Cloud API gateway.
  - Prompt construction tailored for technical code transcription.
  - Native engine client bridging to `exec-audiod` via Unix domain sockets.

### 3. Native Audio Engine (`packages/engine/` - `exec-audiod`)

A specialized, low-latency audio daemon written in Rust:

- **Full-Duplex Pipeline (`duplex.rs`):** Simultaneous microphone capture and speaker loopback reference capture.
- **Acoustic Echo Cancellation (AEC) (`aec.rs`):** WebRTC AEC DSP eliminating speaker feedback from developer voice commands.
- **Voice Activity Detection (VAD) (`detect/`):** Energy and spectral analysis algorithms detecting speech boundaries in real time.
- **Lock-Free Ring Buffers (`ring.rs`):** Real-time safe, non-allocating circular buffers feeding audio frames across threads.
- **Audio Resampling (`resample.rs`):** High-fidelity sample rate conversion (16 kHz and 48 kHz) using `speexdsp-resampler`.
- **Wire Codec (`protocol.rs`):** Line-delimited JSON and binary frame serialization over stdio and Unix domain sockets.

### 4. Exec Canvas & Design Studio (`packages/studio/`)

A comprehensive 2D design and UI prototyping system derived from OpenPencil:

- **Headless Studio Host (`packages/host/`):** Supervised Node.js process acting as the authoritative document owner. Manages Yjs document synchronization, per-actor undo/redo history, and headless CanvasKit rendering for automated screenshot verification.
- **Open Design Formats (`packages/pen/`, `packages/fig/`):** Full read/write support for open `.pen` project files and native import for Figma `.fig` archives.
- **Design JSX (`packages/design-jsx/`):** Declarative component syntax (`<Frame>`, `<Text>`, `<Rect>`, auto-layout) used by AI agents to construct responsive user interfaces.
- **Code Generation & Emitters (`packages/emit/`):** Real-time transformation of canvas layers into production-ready JSX, React components, and Tailwind CSS code.
- **Drafts vs. Canonical Projects:** Unsaved canvases live in `<exec>/drafts/<repo>/<thread>/canvases/<slug>/`. User publication commits canonical projects to `canvases/<slug>/` with generation history preserved in `.exec/design/<slug>/generations/`.

### 5. Authoritative Local Memory (`apps/desktop/src-tauri/crates/exec-memoryd`)

A dedicated Rust daemon providing persistent, private memory for AI agents:

- **File-Authoritative Storage:** Markdown note files serve as the ground truth. Personal notes reside in `~/exec/memory/personal/`, and project notes reside in the active checkout's `.exec/memory/`.
- **Disposable Search Corpus:** High-performance FTS5 BM25 search corpus (`memory_note_search`) embedded within `exec.db`, updated lazily from disk snapshots without requiring heavy vector databases.
- **Conflict Resolution & Recovery:** Process-scoped read tokens, atomic file exchange primitives, staging spools, and automatic recovery protocols that prevent loss from concurrent agent edits or external modifications.
- **Agent Tools:** Exposes `memory_overview`, `memory_retrieve`, and `memory_remember` over the MCP hub.

### 6. Cloud API Gateway (`services/api/`)

A cloud gateway written in Go 1.25 providing multi-tenant synchronization and model access:

- **HTTP Router & Middleware (`internal/http/`):** High-throughput Chi router with Clerk JWT verification, CORS policy enforcement, and per-write streaming deadlines.
- **Inference Gateway (`internal/inference/`):** Provider-neutral model router handling completion and decision requests through adapters such as OpenRouter (`internal/inference/providers/openrouter`).
- **Media Service (`internal/media/`):** Dedicated backend handling image generation jobs for Exec Canvas, managing asset storage and quota limits.
- **Usage & Billing Ledger (`internal/usage/`):** Append-only token and compute settlement ledger tracking consumption across teams and users.
- **Database Migrations (`migrations/`):** Forward and backward Goose SQL migrations verified by automated round-trip tests (`roundtrip_test.go`).

### 7. Internal Rust Crates & Developer CLI

Internal crates within `apps/desktop/src-tauri/crates/`:

- `exec-domain`: Core domain models, SQLite ledger schemas, transaction coordinators, and event buses.
- `exec-agent-sources`: Built-in coding agent adapters, trajectory history discovery, and log parsers.
- `exec-daemon`: Background daemon supervisor implementation (`execd`).
- `exec-protocol`: Serde-derived wire format definitions shared between TypeScript and Rust.
- `exec-fatal-record`: High-reliability, async-independent panic logger that dumps fatal crashes to disk before process termination.
- `exec-mcp-protocol`, `exec-mcp-hub`, `exec-mcp`: Agent tools infrastructure implementing JSON-RPC 2.0 over stdio and local Unix sockets.
- `exec-memory-protocol`: Typed IPC socket contracts for the memory daemon.
- `apps/desktop/native/exec-notify/`: Native macOS notification helper bundle (`Exec Notify.app`, Swift + Rust bridge).

---

## Comprehensive Feature Guide

Exec Console is organized into 21 modular, domain-scoped user features located in `apps/desktop/ui/features/`:

### Conversations & Composer
- **Multi-Harness Chat:** Seamlessly converse with any active coding harness. Live streaming markdown rendering, syntax-highlighted code diffs, and collapsible thinking/reasoning traces.
- **Advanced Composer:** Multi-line prompt editing, file and image drag-and-drop attachments, large paste foldering, prompt target selectors, and a slash-command palette (`/plan`, `/review`, `/canvas`, `/loop`, `/memory`).
- **Tool Execution Pills:** Visual representation of running, completed, or failed agent tool calls, displaying arguments, execution durations, structured JSON output, and inline diffs.
- **Turn Settlement:** Atomic conversation ledger recording all user turns, assistant responses, tool invocations, and token metrics to SQLite.

### Workspace & Document Viewers
- **Multi-Tab Split Layout:** Chat on the left or center with flexible, multi-tab work surfaces on the right.
- **Integrated Viewers:** Monaco-based code editor, live Markdown preview with task checkboxes, side-by-side Git diff viewer, image viewer, and native PDF renderer.
- **File Navigation:** Interactive file tree with Git status badges, quick fuzzy file search (`⌘P`), and context menus for opening, copying paths, and sending files to chat.
- **Changes Rail:** Dedicated Git status strip showing modified, staged, and untracked files with one-click diff reviews.

### Exec Canvas (Design Studio)
- **Visual Design Beside Code:** Interactive 2D design canvas opened in the right split panel, letting developers inspect designs alongside active conversations.
- **Agent Design Creation:** AI agents create frames, configure auto-layouts, add text layers, update styling, and export production code via 24 curated `canvas_*` MCP tools.
- **Figma & Open Standards:** Import Figma `.fig` archives or save to open `.pen` files.
- **Automated Visual Verification:** Agents take headless CanvasKit screenshots of their work to visually verify UI layouts before concluding turns.
- **Code Generation:** Export selected frames or components directly to clean JSX or Tailwind CSS.

### Exec Artifacts
- **Interactive HTML Visualizations Beside Chat:** Self-contained, sandboxed HTML pages, diagrams, reports, and dashboards rendered live in the Artifacts tab alongside the conversation.
- **Immutable Version History:** Every `artifact_write` or `artifact_patch` creates an immutable version with draft-to-repository promotion (`artifacts/<folder>/`) when saved.
- **Real-Render Agent Verification:** Agents verify their rendered pages and exercise interactions (`read`, `snapshot`, `click`, `type`, `scroll`, `press_key`, `evaluate`, `reload`) via `artifact_inspect`, which surfaces any script errors or blocked network loads before handover.

### Plans & Plan Board
- **Committed Plan Documents:** Plans are stored as readable, version-controlled Markdown documents in `.exec/plans/EXE-<n>-<slug>/`.
- **Kanban Plan Board:** Visual tracking of plan statuses across Draft, In Progress, Review, and Completed stages.
- **Bi-Directional Checklist Sync:** Interactive task checklists that synchronize state between the developer UI and the agent's active execution context.
- **Plan Document Mode:** Full-screen Markdown editing for complex implementation specs.

### Autonomous Loops
- **Goal-Driven Automation:** Autonomous routines that execute repeatedly until a defined objective is achieved.
- **Configurable Budgets & Schedules:** Set execution intervals, total time limits, and plan dependencies.
- **Agent Self-Evaluation:** Harnesses use `loop_status`, `loop_history`, and `loop_report` MCP tools to report progress, request human intervention when blocked, or signal successful completion.
- **Durable Audit Records:** Every loop pursuit stores its complete execution log in `.exec/loops/<slug>/runs/<run-id>/`.

### Two-Tier Persistent Memory
- **Personal & Project Separation:** Personal developer preferences and global conventions live in `~/exec/memory/personal/`, while project-specific knowledge lives in `.exec/memory/`.
- **Fast Local Search:** Sub-millisecond BM25 lexical search over SQLite FTS5 index without external embedding calls.
- **Memory Explorer:** UI surface to view, edit, approve, archive, and resolve conflicts in saved notes.
- **Agent Recall:** Agents autonomously retrieve relevant past context and save new lessons using `memory_overview`, `memory_retrieve`, and `memory_remember`.

### Multi-Harness AI Code Reviews
- **Consensus Multi-Agent Reviews:** Concurrently dispatch Git diffs to multiple external coding harnesses (e.g. Claude Code + Codex) to evaluate code quality, detect subtle bugs, and enforce standards.
- **Consensus Findings List:** Automatically correlates insights across reviewers, highlighting overlapping agreements and diverging assessments.
- **Monaco Inline Diff Decorations:** Inline code annotations highlighting identified issues directly on the affected lines.
- **Exportable Reports:** Saves committed review documents to `.exec/reviews/<id>.md`.

### Integrated Terminal (PTY)
- **Native PTY Terminal:** Built on `xterm.js` and supervised native Rust pseudo-terminals.
- **Shell Catalog:** Supports zsh, bash, and fish with customizable themes and fonts.
- **Session Isolation:** Terminal sessions are bound to specific project checkouts and worktrees.
- **Cursor & CLI Integration:** Configures terminal environments with `.cursor/mcp.json` and automatic PATH injection for `exec-mcp`.

### Multi-Agent Orchestration & Teams
- **Team Delegation:** Coordinate tasks across specialized agent personas.
- **Human-In-The-Loop (HITL):** Structured questions, receipt acknowledgments, and decision logs that require developer confirmation before risky operations.
- **Timeline & Execution Drawers:** Inspect event trees, agent handoffs, and token consumption metrics in real time.

### Built-in Browser & Computer Use Automation
- **Isolated Browser Sessions:** Dedicated browser instance providing 10 `browser_*` MCP tools. Each conversation operates in isolated tabs, preventing state contamination.
- **Local Computer Use:** Automated GUI interaction on an isolated agent display via 5 `computer_*` MCP tools (mouse clicking, keyboard input, screen capture).
- **Live Stream Mirror:** Real-time visual stream mirrored in the console via `exec-computer://` with instant human takeover capabilities.

### Push-to-Talk Voice Input
- **Low-Latency Dictation:** Push-to-talk voice activation streaming audio directly into `exec-audiod`.
- **Hardware Echo Cancellation:** Speak naturally while system audio plays without capturing speaker output.
- **Live Waveform & Feedback:** Real-time visual waveform animations and audio confirmation cues.
- **Direct Composer Injection:** Delivers clean, accurate technical transcripts directly into the prompt composer.

### Projects & Git Worktrees
- **Worktree Management:** Create, switch, and delete isolated Git worktrees directly from the console sidebar.
- **Safe Initialization:** Automated repository validation, baseline checkouts, and protection against accidental project deletion.

### Telemetry & Usage
- **Token Accounting:** Per-model and per-session token accounting with detailed cost tracking.

---

## Agent Tools & Model Context Protocol (MCP)

Exec provides a high-reliability implementation of the Model Context Protocol (MCP), enabling external coding harnesses to reach desktop capabilities via standard I/O.

### MCP Topology & Architecture

```mermaid
flowchart LR
    subgraph Agent ["Managed Coding Agent"]
        Harness["Vendor Harness (Claude Code, Codex, Pi, OpenCode, etc.)"]
    end

    subgraph Transport ["MCP Client Transport"]
        Stub["exec-mcp (stdio CLI stub)"]
    end

    subgraph Hub ["Native Daemon Supervisor"]
        MCPHub["exec-mcp-hub\n(Session admission, token validation, 30s deadline)"]
    end

    subgraph Providers ["Tool Providers"]
        BrowserTools["Browser Provider (10 tools)\nbrowser_open, browser_click, browser_read..."]
        ComputerTools["Computer Use Provider (5 tools)\ncomputer_open, computer_frame, computer_click..."]
        ArtifactTools["Artifacts Provider (6 tools)\nartifact_open, artifact_write, artifact_inspect..."]
        CanvasTools["Exec Canvas Provider (24 tools)\ncanvas_open, canvas_render_jsx, canvas_screenshot..."]
        MemoryTools["Memory Provider (3 tools)\nmemory_overview, memory_retrieve, memory_remember"]
        LoopTools["Autonomous Loop Provider (3 tools)\nloop_status, loop_history, loop_report"]
    end

    Harness <-->|"stdio (JSON-RPC 2.0)"| Stub
    Stub <-->|"Unix Domain Socket (/data_root/mcp.sock)"| MCPHub
    MCPHub <-->|"App Provider RPC"| BrowserTools
    MCPHub <-->|"App Provider RPC"| ComputerTools
    MCPHub <-->|"App Provider RPC"| ArtifactTools
    MCPHub <-->|"Studio Host IPC"| CanvasTools
    MCPHub <-->|"Memory Socket"| MemoryTools
    MCPHub <-->|"In-Process Loop Engine"| LoopTools
```

### Curated MCP Tool Catalog

| Group | Tools Count | Primary Tools | Scope & Capabilities |
| :--- | :---: | :--- | :--- |
| **`browser_*`** | 10 | `browser_open`, `browser_tabs`, `browser_close`, `browser_navigate`, `browser_read`, `browser_snapshot`, `browser_click`, `browser_type`, `browser_scroll`, `browser_press_key` | Manages isolated web tabs for each conversation. Navigates, snapshots interactive elements, clicks, types, scrolls, and extracts readable DOM text. |
| **`computer_*`**| 5 | `computer_open`, `computer_frame`, `computer_click`, `computer_type`, `computer_key` | Controls native desktop applications on an isolated virtual display. Captures visual frames and executes pixel-level mouse and keyboard interactions. |
| **`artifact_*`**| 6 | `artifact_list`, `artifact_open`, `artifact_read`, `artifact_write`, `artifact_patch`, `artifact_inspect` | Creates, versions, patches, and interactively inspects sandboxed HTML visualizations and dashboards in the Artifacts tab beside chat. |
| **`canvas_*`** | 24 | `canvas_list`, `canvas_open`, `canvas_read`, `canvas_describe`, `canvas_selection`, `canvas_get_jsx`, `canvas_screenshot`, `canvas_render_jsx`, `canvas_create_frame`, `canvas_update`, `canvas_set_layout`, `canvas_set_text`, `canvas_set_fill`, `canvas_structure`, `canvas_query`, `canvas_variables`, `canvas_export_code`, `canvas_models`, `canvas_generate_image`, `canvas_generation_status`, `canvas_tools`, `canvas_tool_schema`, `canvas_call`, `canvas_apply` | Inspects, modifies, and validates Exec Canvas designs. Renders Design JSX, updates layouts/colors, manages components, generates images, captures verification screenshots, and dispatches extended canvas operations. |
| **`memory_*`** | 3 | `memory_overview`, `memory_retrieve`, `memory_remember` | Queries personal and project memory notes using BM25 ranking, and persists durable engineering lessons and conventions to disk. |
| **`loop_*`** | 3 | `loop_status`, `loop_history`, `loop_report` | Inspects autonomous loop goals, checks past attempt summaries, and reports milestone progress (`continue`, `blocked`, or `achieved`). |

### Harness Delivery & Integration Matrix

| Coding Harness | Connection Mechanism | Injection Owner |
| :--- | :--- | :--- |
| **OpenAI Codex** | `-c mcp_servers.exec.{command,args,env_vars}` argument injection | `packages/core/src/harness-host/mcp/execMcpServer.ts` |
| **Claude Code** | Native SDK `mcpServers.exec` (`type: stdio`) configuration | `packages/core/src/harness-host/mcp/execMcpServer.ts` |
| **ACP Agents** (Copilot, Grok, Kimi, Antigravity via `agy acp`) | stdio server attached via `newSession` and `resumeSession` | `packages/core/src/harness-host/mcp/execMcpServer.ts` |
| **OpenCode** | `OPENCODE_CONFIG_CONTENT` environment configuration (`type: local`) | `packages/core/src/harness-host/mcp/execMcpServer.ts` |
| **Pi** | Dedicated Core MCP client with bundled control extension | `packages/core/src/harness-host/packs/pi/` |
| **Cursor Terminal** | `.cursor/mcp.json` workspace mapping pointing to `exec-mcp` | `apps/desktop/src-tauri/crates/exec-domain/src/pty/browser_mcp_config.rs` |

---

## End-to-End Architectural Pipelines

### Turn Settlement & Event Normalization Pipeline

```mermaid
sequenceDiagram
    autonumber
    actor User as Developer
    participant UI as Exec Console (React 19)
    participant Shell as Tauri Host (Rust)
    participant HH as Harness Host (packages/core)
    participant Agent as Vendor Harness (Claude Code / Codex)
    participant DB as SQLite Ledger (exec.db)

    User->>UI: Submit prompt with attachments in Composer
    UI->>Shell: invokeFinite("conversation_send_turn", payload)
    Shell->>DB: Append user turn to conversation history
    Shell->>HH: Forward dispatch request over child pipe
    HH->>Agent: Translate to vendor protocol (JSON-RPC / NDJSON / ACP)
    loop Event Streaming
        Agent-->>HH: Stream raw chunk (text, tool call, thinking, diff)
        HH->>HH: Normalize event to Exec event envelope
        HH-->>Shell: Forward normalized event
        Shell->>DB: Persist incremental turn state
        Shell-->>UI: Push typed event via WebKit event sink
        UI-->>User: Render live markdown bubble, thinking trace, or tool pill
    end
    Agent-->>HH: Vendor turn completion signal
    HH->>HH: Validate turn settlement invariant
    HH-->>Shell: Turn complete receipt
    Shell->>DB: Finalize turn record and commit transaction
    Shell-->>UI: Push turn settled event
```

### Voice Input & Audio Processing Pipeline

```mermaid
flowchart TD
    subgraph Capture ["Physical Audio Layer"]
        Mic["Microphone Input (48 kHz / 16 kHz)"]
        Speaker["System Audio Output (Echo Reference)"]
    end

    subgraph Engine ["exec-audiod (packages/engine)"]
        Resample["Sample Rate Conversion\n(speexdsp-resampler)"]
        AEC["Acoustic Echo Cancellation\n(WebRTC AEC)"]
        VAD["Voice Activity Detection\n(Energy & Spectral Analysis)"]
        RingBuffer["Lock-Free Circular Ring Buffer"]
    end

    subgraph VoiceHost ["Voice Input Host (packages/core)"]
        EngineBridge["engineClient.ts (Unix Socket / stdio)"]
        SessionMgr["Audio Session & Token Manager"]
        RealtimeConn["WebSocket Realtime Stream\n(Ephemeral Token from Cloud API)"]
    end

    subgraph Console ["Exec Console UI"]
        Waveform["Voice Button & Waveform Visualizer"]
        Composer["Composer Input Field"]
    end

    Mic --> Resample
    Speaker --> AEC
    Resample --> AEC
    AEC --> VAD
    VAD --> RingBuffer
    RingBuffer --> EngineBridge
    EngineBridge --> SessionMgr
    SessionMgr --> RealtimeConn
    RealtimeConn --"Interim & Final Transcripts"--> SessionMgr
    SessionMgr --"Final Transcript"--> Composer
    VAD --"Audio Activity State"--> Waveform
```

### Exec Canvas Visual Design Pipeline

```mermaid
flowchart LR
    subgraph AgentChat ["AI Agent Turn / User"]
        AgentPrompt["Agent or Developer prompt"]
        JSXCall["canvas_render_jsx\n(<Frame>, <Text>, <Rect>)"]
        ImgCall["canvas_generate_image\n(Prompt, Ref IDs, Model)"]
    end

    subgraph StudioSubsystem ["Exec Canvas (packages/studio)"]
        HeadlessHost["Studio Headless Host\n(Document Authority, Per-Actor Undo)"]
        YjsDoc["Yjs Document State\n(.pen open format)"]
        CanvasKit["CanvasKit Renderer\n(Headless Screenshot Verification)"]
    end

    subgraph DesktopUI ["Exec Console UI"]
        CanvasView["CanvasView (Right Split)\nLayers, Design Inspector, Export"]
    end

    subgraph CloudMedia ["Cloud API (services/api)"]
        MediaService["internal/media Service\nAsset Catalog & Job Tracker"]
        OpenRouter["OpenRouter API\nImage Generation Models"]
    end

    AgentPrompt --> JSXCall
    JSXCall --> HeadlessHost
    HeadlessHost --> YjsDoc
    YjsDoc --> CanvasKit
    CanvasKit --"canvas_screenshot verification"--> AgentPrompt
    YjsDoc <-->|"Yjs Replica Sync"| CanvasView

    ImgCall --> MediaService
    MediaService --> OpenRouter
    OpenRouter --"Generated Image Bytes"--> MediaService
    MediaService --"Install Asset to .exec/design/<slug>/"--> HeadlessHost
```

### Autonomous Loop Pursuit Lifecycle

```mermaid
stateDiagram-v2
    [*] --> Scheduled: Loop Created (Goal, Schedule, Plan Settings)
    Scheduled --> Starting: Trigger Schedule / Manual Start
    Starting --> Admitted: Verify Account Lease & Run Budget
    Admitted --> InPursuit: Launch Managed Agent Session

    state InPursuit {
        [*] --> Working: Execute Tasks & Modify Worktree
        Working --> CheckPlan: Verify Plan Checklist Items
        CheckPlan --> ToolEvaluation: Agent calls loop_status / loop_report
        ToolEvaluation --> Working: Next Iteration / keep_working
    }

    InPursuit --> Blocked: Agent reports blocked / Missing Preconditions
    Blocked --> InPursuit: Human-In-The-Loop Intervention & Resume

    InPursuit --> Achieved: Agent reports achieved (All plans valid & done)
    InPursuit --> Expired: Pursuit Deadline Reached (Max 12h)

    Achieved --> Settled: Finalize Run Ledger & Generate Summary
    Expired --> Settled: Mark Incomplete & Retain Artifacts
    Settled --> [*]
```

---

## Repository Structure & Subsystem Map

```text
vox/
├── apps/
│   └── desktop/                      # Tauri v2 Desktop Application
│       ├── ui/                       # React 19 Frontend (WKWebView)
│       │   ├── app/                  # Application composition, layout, routing, providers
│       │   ├── auth/                 # Standalone secondary OAuth window (auth.html)
│       │   ├── platform/             # Typed Tauri IPC clients & Clerk auth bridges
│       │   ├── entities/             # Shared domain entities (workspace, tab, session)
│       │   ├── features/             # 21 domain-scoped user features (conversations, plans, etc.)
│       │   ├── components/           # Presentation primitives, skeletons, central icon catalog
│       │   └── styles/               # Astryx tokens (index.css) & window geometry (console.css)
│       ├── native/
│       │   └── exec-notify/          # Native macOS notification helper bundle (Swift + Rust)
│       └── src-tauri/                # Privileged Rust Desktop Shell
│           ├── src/                  # Tauri host composition, supervisor, fs, auth, store
│           └── crates/               # Internal Rust Workspace Crates
│               ├── exec-domain/      # Domain models, SQLite ledger, transaction history
│               ├── exec-agent-sources/# Built-in agent adapters, trajectory discovery & parsers
│               ├── exec-daemon/      # Standalone process supervisor (execd)
│               ├── exec-protocol/    # Wire protocols & serde schema generators
│               ├── exec-fatal-record/# Async-independent panic & crash logger
│               ├── exec-mcp-protocol/# Wire contracts for agent tools
│               ├── exec-mcp-hub/     # MCP admission, routing & session supervisor
│               ├── exec-mcp/         # Stdio stub binary launched by coding agents
│               ├── exec-memory-protocol/# Typed socket protocol for memory child
│               └── exec-memoryd/     # Authoritative note memory & FTS5 BM25 search
│
├── packages/
│   ├── core/                         # Core TypeScript Subsystem
│   │   ├── src/
│   │   │   ├── harness-host/         # Multi-vendor coding harness orchestrator & packs
│   │   │   ├── voice-input/          # Voice capture coordination & prompt construction
│   │   │   ├── exec-protocol/        # JSON schemas & generated TypeScript interfaces
│   │   │   └── audio/                # Client bridge to exec-audiod engine
│   │   └── test/                     # Node test runner unit & integration suites
│   │
│   ├── engine/                       # Native Audio Engine Subsystem
│   │   └── execd/src/                # Rust audio daemon: AEC, VAD, ring buffers, resampling
│   │
│   ├── studio/                       # Exec Canvas Design & Prototyping Subsystem
│   │   ├── packages/
│   │   │   ├── host/                 # Authoritative headless Studio Host & CanvasKit renderer
│   │   │   ├── core/                 # Core canvas primitives, geometry & color math
│   │   │   ├── scene-graph/          # Scene graph tree & manipulation primitives
│   │   │   ├── design-jsx/           # JSX parser & renderer for design primitives
│   │   │   ├── emit/                 # Code generation (JSX & Tailwind CSS emitters)
│   │   │   ├── fig/                  # Figma archive (.fig) importer
│   │   │   ├── pen/                  # Open .pen file format serializer
│   │   │   ├── sync/                 # Yjs collaborative state synchronization
│   │   │   └── tools/                # Canvas MCP tool definitions & handlers
│   │   └── test/                     # Canvas unit and integration tests
│   │
│   └── runtime-diagnostics/          # Crash recording & diagnostic runtime crate
│
├── services/
│   └── api/                          # Cloud API Gateway (Go 1.25)
│       ├── cmd/                      # Binary entrypoints (api, migrate)
│       ├── internal/                 # Private packages (http, db, inference, media, usage)
│       └── migrations/               # Numbered forward/backward Goose SQL migrations
│
├── docs/                             # Canonical Repository Specifications
│   ├── architecture/                 # In-depth architectural rules (modularity, security, etc.)
│   ├── contracts/                    # Wire contracts (ipc.md, mcp.md, api.md, events.md)
│   └── agent-context/                # Subsystem maps & dependency blast-radius guides
│
├── scripts/                          # Monorepo Build, QA & Verification Scripts
│   ├── agents/                       # Parallel gate verification runner (agent-verify)
│   ├── build/                        # Release sidecar staging and bundle scripts
│   ├── dev/                          # Local development supervisor scripts
│   └── qa/                           # Isolated desktop QA automation
│
├── Makefile                          # Unified monorepo command surface
└── AGENTS.md                         # Universal Agent Engineering Contract
```

---

## Astryx Design System

Exec Console uses the **Astryx design system**, enforcing visual consistency, semantic tokens, and accessibility across macOS dark and light appearances:

- **Strict Token Taxonomy:** Raw hex codes (`#fff`), arbitrary `rgba()`, raw pixel shadows, and ad-hoc border radii are prohibited in UI code.
- **Semantic Tokens:**
  - Shapes: `rounded-card`, `rounded-sm`, `rounded-button`, `rounded-pill`.
  - Shadows: `shadow-floating`, `shadow-panel`, `shadow-overlay`.
  - Surfaces: `bg-card`, `bg-sidebar`, `bg-popover`, `text-card-foreground`, `border-border`.
- **Copy Standards:** User-facing UI copy strictly avoids internal infrastructure jargon (forbidden: `sidecar`, `bridge`, `transport`, `IPC rejected`, `handshake`). Always use plain dashes (`-`) rather than em dashes.

---

## Local Development & Operational Workflows

### Prerequisites & Native Toolchain

Ensure the following tools are installed:
- **Node.js:** v20+ with npm.
- **Rust:** 1.80+ with `cargo` (`rustup default stable`).
- **Go:** 1.25+ for cloud services.
- **Docker:** Docker Desktop running locally for PostgreSQL.
- **macOS Build Utilities:**
  ```bash
  brew install cmake meson ninja pkg-config
  ```

Add Cargo and native Clang paths to your shell configuration:
```bash
export PATH="$HOME/.cargo/bin:$PATH"
export LIBRARY_PATH="/Library/Developer/CommandLineTools/usr/lib/clang/21/lib/darwin:$LIBRARY_PATH"
```

### Quickstart Development Commands

The root `Makefile` provides unified control over the entire monorepo:

```bash
# 1. First-time setup: install package-local dependencies
make install

# 2. Configure local environment variables
cp .env.example .env

# 3. Build native audio engine binary (exec-audiod)
make engine

# 4. Start local development stack (Postgres, migrations, API, Vite & Tauri Console)
make dev
```

`make dev` starts PostgreSQL via Docker Compose, waits for health checks, applies forward database migrations, starts the Go API, and launches Tauri and Vite in a single foreground terminal with timestamped, labeled diagnostics. Pressing `Ctrl-C` stops the foreground processes while preserving the PostgreSQL container for debugging.

To stop development and clean up Docker resources:
```bash
make stop
```

### Focused Development Commands

```bash
make ui                 # Launch web UI overlay only (browser mock)
make api                # Run only the Go API gateway with auto-migrations
make migrate            # Apply all pending database migrations
make migrate-status     # Display migration status
make voice-input-smoke  # Verify Voice Input Host handshake
make harness-check      # Ensure clean entry points do not reach legacy code
```

### Database Operations & Snapshot Inspection

Inspect the local desktop SQLite database:
```bash
make sqlite-db-path     # Print active SQLite DB path
make sqlite-db          # Open read-only sqlite3 shell on active DB
make sqlite-db-snapshot # Create a snapshot at /tmp/exec-snapshot.db for DBeaver
```

### Isolated Desktop QA on macOS

Exec provides an isolated QA environment that runs on a virtual display, enabling full automation testing (clicks, typing, scrolling, screenshots) without interfering with the developer's primary desktop:

```bash
make qa-dev             # Launch isolated QA window on secondary virtual display
python3 scripts/qa/control.py --dev status  # Inspect status of isolated window
make qa-stop            # Stop QA window and clean build artifacts
```

### Packaging & Distribution

```bash
make desktop-sidecars   # Compile and stage execd and exec-mcp binaries
make desktop-app        # Build commercial/local macOS Exec.app in desktop-build/
make desktop-app-oss    # Build hermetic zero-setup OSS Exec.app (bundled Go API + PostgreSQL 16)
make build-dmg          # Build commercial/local macOS Exec.app + DMG in desktop-build/
make build-dmg-oss      # Build hermetic zero-setup OSS macOS Exec.app + DMG in desktop-build/
```

Drag Exec to Applications from the mounted DMG before launching. The staging
copy may live under a macOS-protected folder such as Desktop.

`make desktop-app-oss` and `make build-dmg-oss` compile Exec under a sanitized
hermetic environment (ignoring any root `.env` file and requiring no `.env` on
disk), bundle `exec-api` and a private relocated PostgreSQL 16 runtime inside
`Exec.app/Contents/Resources/oss-runtime`, archive Rust `.dSYM` bundles into
`desktop-build/dsyms` before stripping symbols, and produce
`desktop-build/Exec_<version>_<arch>.dmg` ready for zero-setup local launch.
`make desktop-app` and `make build-dmg` build the standard commercial/cloud
bundle without embedding `oss-runtime`.

For distribution, set `APPLE_SIGNING_IDENTITY` to a Developer ID Application
identity and `EXEC_NOTARY_PROFILE` to a stored `notarytool` Keychain profile
before running `make build-dmg-oss` or `make build-dmg`. This validates signing
configuration up front, signs nested binaries with Hardened Runtime and secure
timestamps, notarizes the installer, and validates both `stapler` and `spctl`
before publishing the DMG. Builds with an ad hoc signature are for local
testing, and macOS may ask for access again after a rebuild.

The OSS app owns its Go API and PostgreSQL on the Mac. The API selects a
loopback port at startup, and PostgreSQL accepts connections through a private
Unix socket. Exec applies its bundled migrations before API-dependent features
become available. Full Quit stops the backend and user data remains in
Application Support.

In OSS onboarding and **Settings → General → API keys**, an OpenRouter key
enables Memory, Studio AI, and system-wide dictation. The optional Google
Gemini key enables live voice and voice previews and takes precedence for
dictation. With OpenRouter alone, Exec transcribes the recording after you
release the dictation shortcut. You can skip both keys and use the local
workspace, projects, terminals, and configured coding agents.

The OSS build compiles checksum-pinned PostgreSQL 16.16 from source for
Exec’s macOS deployment target. Set `EXEC_OSS_POSTGRES_PREFIX` to reuse a
matching installation. To test an Apple silicon installer on a build machine, run
`node scripts/release/smoke-oss-dmg.mjs <path-to-dmg>`. The check mounts the
DMG and verifies its bundled backend using disposable data, including saving
an Orchestration preference, recovering the API, and restoring the database.

### Releasing & Auto-Updates

Exec ships macOS releases from `main` via `.github/workflows/desktop-release.yml` (using the `Release` GitHub Environment) and delivers cryptographic in-app updates in **Settings -> General -> Software update**.

#### 1. One-Time Setup (Required Once)

Generate a permanent Ed25519 update keypair on your Mac:

```bash
make release-keypair
```

Save a backup copy in your password manager (never rotate it after shipping `v0.1.0`), then add it to **GitHub -> Settings -> Environments -> `Release`**:

| Secret | Required | Value |
| :--- | :--- | :--- |
| `MOTION3D_SIGNING_SEED_HEX` | Yes (already set) | 64-char hex seed for the `motion3d-v1` component |
| `EXEC_UPDATE_SIGNING_KEY` | Yes | `privateKeyBase64` printed by `make release-keypair` |

#### 2. Ship a New Version from `main`

Once your changes are merged and pushed to `main`:

```bash
make release-dry-run          # Preview next auto-incremented version (e.g. v0.1.0 -> v0.1.1)
make release                  # Build, sign, verify, and publish to GitHub Releases
make release VERSION=0.2.0    # Optional: override the automatic +1 version
```

Each run automatically computes the next version from GitHub Releases (no manual version commits to protected `main`), builds the hermetic OSS bundle, and atomically publishes four assets:
- `Exec_<version>_aarch64.dmg` (first-time installer)
- `Exec_<version>_aarch64.app.zip` (in-app update archive)
- `latest.json` (Ed25519-signed update manifest served at `/releases/latest/download/latest.json`)
- `Exec_<version>_aarch64.dsyms.zip` (crash symbol archive)

Existing users on older versions automatically see an **Update** badge in **Settings -> General** and can click **Update and restart** to verify, back up their local database, swap `/Applications/Exec.app`, and relaunch in place.

#### 3. First-Time Install

The public release requires five Apple credentials in the `Release` GitHub
Environment. Set `APPLE_SIGNING_IDENTITY`, `APPLE_CERTIFICATE_P12_BASE64`,
`APPLE_CERTIFICATE_PASSWORD`, `APPLE_ID`, and
`APPLE_APP_SPECIFIC_PASSWORD`. The workflow signs and notarizes the app and
DMG and runs the installed-backend check before publishing.
The release runner also needs matching Linux runner archives for remote
Orchestration, supplied by `EXEC_LINUX_RUNNER_BUNDLE_DIR`.

On a clean Apple silicon Mac, download and open the public DMG, drag Exec to
Applications, and open it from Finder. Complete onboarding, change an
Orchestration preference, then use Quit Exec. Reopen Exec to verify the saved
setting. This checks Gatekeeper, onboarding, and the GUI lifecycle on the
release artifact.

---

## Master Verification Gates

Exec enforces a rigorous, parallel master verification sequence. Full repository verification is executed exclusively through the gate runner:

```bash
bash scripts/agents/agent-verify
```

The runner executes 25 verification gates concurrently at low CPU priority (plus 2 opt-in packaging gates when invoked with `--with-build`), bounded by timeouts, protected by a machine-wide lock, and with automatic cleanup:

| Gate | Category | Checked Surface |
| :--- | :--- | :--- |
| `line-budget` | Modularity | Enforces `<300 lines` limit for standard implementation files. |
| `line-budget-test` | Integrity | Tests the line-counting verification scripts. |
| `ci-workflows` | CI/CD | Validates GitHub Actions workflow integrity. |
| `memory-reset-test` | Memory | Verifies memory reset tag repair and migration tooling. |
| `agent-context` | Documentation | Verifies system topology and dependency blast-radius maps. |
| `diff-check` | Git | Verifies clean whitespace and git diff invariants. |
| `qa-native` | Packaging | Verifies native binary placement and activation scripts. |
| `runtime-staging`| Staging | Validates staging scripts for Studio and harness runtimes. |
| `studio-lint` | Canvas | ESLint gate across `packages/studio`. |
| `studio-typecheck`| Canvas | TypeScript type-check across all Canvas packages. |
| `studio-test` | Canvas | Vitest test suites for Canvas scene graph, host, and tools. |
| `core-typecheck` | Core Runtime | TypeScript type-check across `packages/core`. |
| `core-lint` | Core Runtime | ESLint gate across `packages/core`. |
| `core-protocol` | Core Runtime | Validates JSON schema synchronization (`protocol.schema.json`). |
| `core-test` | Core Runtime | Node.js test runner suites for Harness Host and Voice Host. |
| `desktop-lint` | Desktop UI | ESLint gate across `apps/desktop/ui`. |
| `desktop-typecheck`| Desktop UI | TypeScript type-check across desktop React codebase. |
| `desktop-ui` | Desktop UI | Vitest unit and component test suites for UI features. |
| `reliability-faults`| Reliability | Bounded cross-layer fault-injection and recovery tests. |
| `go` | Cloud API | `go vet` and test suites across all Go packages and migrations. |
| `tauri-fmt` | Desktop Host | Formatting checks on all desktop Rust crates. |
| `tauri-test` | Desktop Host | Workspace-wide Rust integration tests with test harness. |
| `tauri-clippy` | Desktop Host | Strict Clippy checks (`-D warnings -D clippy::all`) on Rust crates. |

> [!TIP]
> **Fast Test Iteration:** While actively developing, do not run the entire verification suite. Run only the test file you are touching (e.g. `npm --prefix apps/desktop exec vitest -- run <file>`), or run a targeted gate:
> ```bash
> bash scripts/agents/agent-verify --only desktop-typecheck,desktop-ui
> ```
> Run the full `bash scripts/agents/agent-verify` pass once before completing your task.
