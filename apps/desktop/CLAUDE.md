# Desktop Subsystem (Tauri v2 + React Console UI)

@AGENTS.md
Reference: [`docs/architecture/desktop.md`](../../docs/architecture/desktop.md)

## Claude Code Quick Verification

When working on desktop UI or Tauri Rust code, run:

```bash
# 1. TypeScript verification
npm --prefix apps/desktop run typecheck

# 2. Modern UI Vitest tests
npm --prefix apps/desktop run test:ui

# 3. Desktop integration tests
npm --prefix apps/desktop run test:legacy

# 4. Full desktop test suite
npm --prefix apps/desktop test

# 5. Rust shell tests & clippy
cd apps/desktop/src-tauri && cargo test && cargo clippy --all-targets -- -D warnings
```

## Folder Routing & File Creation Guide

```text
apps/desktop/ui/
├── app/          # Bootstrap, layout regions (ConsoleAppLayout), routing, shell chrome, root providers (<250L)
├── auth/         # Standalone secondary OAuth popup window (auth.html, main.tsx) (<200L)
├── components/   # Pure presentation widgets (atoms, skeletons, icons, modal). NO domain logic (<150L)
├── entities/     # Shared domain models (workspace, tabs, harness). Pure TS, NO React/UI (<100L)
├── features/     # 19 domain-scoped features (conversations, terminal, plans, etc.). public.ts barrel! (<200L)
├── platform/     # Host abstraction (platform/tauri/ invokeFinite 45s watchdog, platform/clerk/) (<200L)
└── styles/       # Astryx tokens (index.css) and window geometry (console.css)
```

- **New UI Feature:** Create under `ui/features/<feature-name>/` (`public.ts`, `model/`, `api/`, `runtime/` or `hooks/`, `components/`, `__tests__/`).
- **Feature Domain Logic:** Pure logic & types in `ui/features/<feature-name>/model/` (<100L).
- **Feature State/Effects:** Custom hooks in `ui/features/<feature-name>/runtime/` or `hooks/` (<200L).
- **Presentation Component:** Small visual component in `ui/features/<feature-name>/components/` (<200L).
- **Shared Domain Model:** Place in `ui/entities/<entity-name>/model/` (<100L).
- **Shared UI Primitive / Skeleton:** Place in `ui/components/` or `ui/components/skeletons/` (<150L).
- **IPC Client:** Place in `ui/platform/tauri/<domain>/` using `invokeFinite()`. Never use raw `invoke()`.
- **Rust Command:** Place in `src-tauri/src/<domain>/` and register in `src-tauri/src/main.rs`.
- **Unit Tests:** Collocate with code under `ui/**/__tests__/<name>.test.tsx` (runs with Vitest).

## Mandatory Constraints for Claude Code

1. **Line Budget (< 300 lines):** Every newly created file MUST remain `< 300 lines`. Split UI views into hooks (`use<Feature>State.ts`) and child components before expanding. Files >500 lines are refactoring signals; 1,000+ lines are hard blockers.
2. **Astryx Tokens:** Never use raw hex colors, raw `rgba()`, raw pixel shadows, or arbitrary border radii (`rounded-xl`). Use Astryx tokens: `rounded-card`, `rounded-sm`, `shadow-floating`, `shadow-panel`, `bg-card`, `text-card-foreground`, `border-border`.
3. **Copy & Error UX:** Never use forbidden jargon in UI copy (`sidecar`, `bridge`, `IPC rejected`, `transport`, `local service`, `handshake`). Never use em dashes (`—`); use a plain dash (`-`).
4. **macOS WebKit Engine:** The webview is WKWebView. For click/focus/hover bugs that pass in browser but fail in desktop, run `/webview-ui-debugging`.
