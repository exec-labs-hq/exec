# Modularity & Code Health Standard

This rule governs file sizing, modular boundaries, single responsibility, and architectural decomposition across all languages in this repository (TypeScript, Rust, Go).

## The File Size Contract

Monolithic files degrade agent reasoning, cause context window bloat, and produce hallucinated or truncated edits. Every coding agent must follow these line-count thresholds:

| Line Count | Health Tier | Mandatory Agent Action |
| :--- | :--- | :--- |
| **< 300 lines** | **Healthy** | Target size for standard implementation files. Maintain this tier whenever possible. |
| **300 – 500 lines** | **Review** | Acceptable only when cohesion demands it. Review whether state, helpers, or types should be separated. |
| **500 – 1,000 lines** | **Refactor Signal** | Strong signal to evaluate decomposition. Do not add broad new features without splitting off helpers. |
| **1,000+ lines** | **Monolith** | **Mandatory decomposition**. Agents must not append new features to a 1,000+ line file without first planning its decomposition into a directory module or sub-components. |

*Note: Use engineering judgment rather than blindly splitting files if a split would create cyclic dependencies or artificial abstractions. But always split functionality before a file becomes a monolith.*

## Core Principles

1. **Single Responsibility Principle (SRP):**
   - Every file must have one primary reason to change.
   - A React component file renders UI. It does not manage complex transport protocol logic.
   - A Rust module defines domain entities or persistence, not both simultaneously.
2. **Separation of Concerns:**
   - **UI Layer:** Visual presentation, layout, and component-local visual state only.
   - **State Layer:** Custom hooks or state containers (`useHarnessSession.ts`).
   - **Domain / Business Logic:** Pure functions, calculations, and state machines with zero UI or transport dependencies.
   - **Infrastructure / Data Access:** IPC wrappers, SQLite repositories, and network clients.
3. **Inward Dependency Direction:**
   - Presentation depends on Business Logic.
   - Business Logic depends on Domain Interfaces.
   - Infrastructure implements Domain Interfaces.
   - Never allow transport details (IPC, HTTP, Tauri) to leak into domain business logic.
4. **No God Files / God Objects:**
   - If a file exports dozens of unrelated functions or handles 10+ distinct IPC events, decompose it by domain boundary.
5. **No Circular Dependencies:**
   - Modules must form a Directed Acyclic Graph (DAG). If module A requires module B, module B must never import module A. Extract shared interfaces or types to a leaf module.

## Decomposition Patterns by Subsystem

### 1. React Desktop UI (`apps/desktop/ui`)
See full architectural reference: [`rules/desktop-architecture.md`](desktop-architecture.md).
When a component or feature grows:
- Keep every file strictly **< 300 lines**.
- Structure features under `ui/features/<feature-name>/` with single-responsibility boundaries:
  ```text
  ui/features/<feature-name>/
  ├── public.ts             # Public export boundary (<50 lines)
  ├── model/                # Pure domain logic, types, contracts (<100 lines/file)
  ├── api/ (or api.ts)      # Typed platform IPC calls (<150 lines)
  ├── runtime/ or hooks/    # Custom React hooks (use<Feature>State.ts <200 lines)
  ├── components/           # Presentation UI subcomponents (<200 lines each)
  ├── screens/              # Route view container (<250 lines)
  └── __tests__/            # Collocated Vitest unit tests
  ```
- Extract state management and effects into a custom hook: `use<Feature>State.ts`.
- Extract sub-sections into child components: `<Feature>Header.tsx`, `<Feature>List.tsx`, `<Feature>EmptyState.tsx`.
- Extract formatting, label generators, and type mappers into pure utility files in `model/`.

### 2. IPC Bridges (`apps/desktop/ui/platform/tauri`)
- Keep IPC modules strictly domain-scoped under `ui/platform/tauri/`:
  - `tauri/harness/` (conversations, artifacts, sessions, tasks)
  - `tauri/projects/` (workspace, starts, operations, picker)
  - `tauri/terminal/` (pty, catalog)
  - `tauri/files/` (entries, content, preview, system)
  - `tauri/git/` (workspace, contracts)
  - `tauri/client.ts` (Base `invokeFinite` 45s watchdog wrapper)
- Always bound IPC with `invokeFinite()`. Never use raw `invoke()`.

### 3. Rust Backend (`apps/desktop/src-tauri` and `crates`)
- Decompose monolithic files (`main.rs`, `migrations.rs`) into directory modules using Rust's `mod.rs` or submodule pattern:
  ```text
  store/
  ├── mod.rs                   # Public exports and facade (<100 lines)
  ├── migrations/              # Versioned migrations in separate files
  │   ├── mod.rs
  │   ├── v1_initial.rs
  │   └── v2_loops.rs
  └── ledger.rs
  ```

### 4. TypeScript Core (`packages/core`)
- Split host files (`host.ts`) into protocol handlers, session supervisors, and transport bridges.
