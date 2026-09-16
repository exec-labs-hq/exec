---
description: Reference the desktop folder hierarchy and file placement decision tree
---

Display the desktop folder structure and file placement rules:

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

### Where to Create New Files:
- **New UI Feature:** `ui/features/<feature-name>/` (`public.ts`, `model/`, `api/`, `runtime/` or `hooks/`, `components/`, `__tests__/`).
- **Feature Domain Logic:** `ui/features/<feature-name>/model/`.
- **Feature Hook/State:** `ui/features/<feature-name>/runtime/` or `hooks/`.
- **UI Subcomponent:** `ui/features/<feature-name>/components/`.
- **Shared Domain Model:** `ui/entities/<entity-name>/model/`.
- **Shared Primitive / Skeleton:** `ui/components/` or `ui/components/skeletons/`.
- **IPC Client Call:** `ui/platform/tauri/<domain>/` via `invokeFinite()`.
- **Rust Command:** `src-tauri/src/<domain>/` and register in `src-tauri/src/main.rs`.
- **Unit Test:** Collocated in `ui/**/__tests__/<name>.test.tsx` (run with `npm run test:ui`).

### File Size Budget:
- `< 300 lines`: Healthy baseline (mandatory for all new files).
- `300–500 lines`: Review and decompose.
- `500–1000 lines`: Refactor signal.
- `1000+ lines`: Monolith blocker.

Full specification: [`docs/architecture/desktop.md`](../../docs/architecture/desktop.md).
