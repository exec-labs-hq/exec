---
name: desktop-architecture
description: Reference the desktop folder hierarchy, file placement decision tree, and modularity limits (<300 lines).
---

# Skill: Desktop Architecture & Folder Navigation

Use when creating new files or modifying features in `apps/desktop/`.

## Folder Quick Reference

```text
apps/desktop/ui/
├── app/                  # Application bootstrap, console layout, shell chrome, and providers
├── auth/                 # Standalone authentication window (auth.html)
├── organization/         # Tenancy context, roles, and gating
├── platform/             # Host platform abstraction layer (tauri/ IPC modules and clerk/ auth)
├── entities/             # Cross-feature shared domain entities (workspace-tab, workspace, harness)
├── features/             # 19 domain-scoped feature modules (plans, reviews, conversations, etc.)
├── components/           # Shared presentation primitives, skeletons, and icon catalog
└── styles/               # Astryx tokens (index.css) and console CSS
```

## Folder Roles & Architectural Boundaries

| Directory | Role | Budget | Strict Invariant |
| :--- | :--- | :--- | :--- |
| **`ui/app/`** | Root window bootstrap, shell chrome, layout regions, routing | `< 250L` | Zero feature logic. Shell & routing only. |
| **`ui/auth/`** | Standalone secondary OAuth window (`auth.html`) | `< 200L` | Isolated from main window. Never mix components. |
| **`ui/components/`** | Shared presentational primitives, icons, skeletons | `< 150L` | Dumb presentation only. Zero domain/feature logic. |
| **`ui/entities/`** | Cross-feature business models, schemas, reducers | `< 100L` | Pure TypeScript logic. Never import React or UI. |
| **`ui/features/`** | 19 encapsulated feature slices (see anatomy below) | `< 200L` | External imports MUST use `public.ts` barrel. |
| **`ui/platform/`** | Host abstraction (Tauri IPC via `invokeFinite`, Clerk) | `< 200L` | Never call raw `invoke()`; always use 45s watchdog. |
| **`ui/styles/`** | Astryx design tokens, theme vars, window geometry | N/A | Never use raw hex, arbitrary radii, or raw rgba. |

## Feature Module Anatomy (`ui/features/<feature>/`)

Every feature module MUST follow this internal structure:
- `public.ts`: Mandatory external export barrel. External modules may ONLY import from this file.
- `model/`: Pure business logic, types, and reducers (<100 lines). NO React imports.
- `api/` (or `api.ts`): Typed calls using `platform/tauri` clients.
- `runtime/` or `hooks/`: Custom React hooks (<200 lines).
- `components/`: Subcomponents (<200 lines each).
- `screens/`: Page views (<250 lines).
- `__tests__/`: Collocated Vitest unit tests (`*.test.ts`, `*.test.tsx`).

## File Placement Decision Tree

- **New UI Feature:** `ui/features/<feature-name>/` with full anatomy above.
- **Feature Domain Logic:** `ui/features/<feature-name>/model/`.
- **Feature State/Hook:** `ui/features/<feature-name>/runtime/` or `hooks/`.
- **UI Subcomponent:** `ui/features/<feature-name>/components/`.
- **Shared Domain Model (cross-feature):** `ui/entities/<entity-name>/model/`.
- **Shared Primitive / Skeleton / Icon:** `ui/components/` or `ui/components/skeletons/` or `ui/components/icons/`.
- **Tauri IPC Client Call:** `ui/platform/tauri/<domain>/` via `invokeFinite()`.
- **Rust Tauri Command:** `src-tauri/src/<domain>/` and registered in `src-tauri/src/main.rs`.
- **Unit Test:** Collocated in `ui/**/__tests__/<name>.test.tsx` (run with `npm run test:ui`).

## Modularity Standard
- Files MUST stay **< 300 lines**.
- Split UI views into custom hooks and subcomponents before expanding.

Full architectural contract: [`docs/architecture/desktop.md`](../../docs/architecture/desktop.md).
