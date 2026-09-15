# Desktop Subsystem (Tauri v2 + React Console UI)

Local instructions for agents working within `apps/desktop/`.

## Architecture & Trust Boundary

- **Trust Boundary:** Rust (`src-tauri/`) is privileged; React (`ui/`) is untrusted.
- React must never:
  - Spawn child processes directly.
  - Access filesystem or OS keychain directly.
  - Read provider API keys or Clerk session secrets.
- All privileged calls must use typed commands via `invokeFinite` from `ui/shared/ipc.ts` (wraps Tauri `invoke` with a 45s watchdog).
- Webview engine is **WKWebView (WebKit)**, not Chromium. If UI focus or click interactions fail in the app, activate `.agent/skills/webview-ui-debugging/SKILL.md`.

## Design System & Copy

- Use Astryx design tokens (`.agent/rules/design-system.md`).
- Never use raw hex colors, raw shadows, or arbitrary border radii (`rounded-xl`, `rounded-md`). Use `rounded-card`, `rounded-sm`, `shadow-floating`, `shadow-panel`.
- Never use internal technical jargon in UI copy (`sidecar`, `bridge`, `IPC rejected`). See `.agent/rules/error-ux.md`.

## Modularity & File Size

- Strictly adhere to `.agent/rules/modularity.md`.
- Target file length is **< 300 lines**.
- Split complex UI components into sub-views, custom hooks (`use<Feature>State.ts`), and pure formatters.
- Avoid bloating `main.tsx` or `ipc.ts`.

## Local Verification Gates

```bash
# TypeScript check
npm --prefix apps/desktop run typecheck

# Unit tests
npm --prefix apps/desktop test

# Rust tests & clippy
cd apps/desktop/src-tauri && cargo test && cargo clippy --all-targets -- -D warnings
```
