# Desktop Subsystem (Tauri v2 + React Console UI)

@AGENTS.md

## Claude Code Quick Verification

When working on desktop UI or Tauri Rust code:

```bash
# TypeScript verification
npm --prefix apps/desktop run typecheck

# Unit tests
npm --prefix apps/desktop test

# Rust shell tests & clippy
cd apps/desktop/src-tauri && cargo test && cargo clippy --all-targets -- -D warnings
```

## Key Rules for Claude Code
- Engine is **WKWebView** (macOS WebKit). For UI click/focus issues, invoke `/webview-ui-debugging`.
- Always use Astryx tokens: `rounded-card`, `rounded-sm`, `shadow-floating`, `shadow-panel`.
- Never use raw hex/rgba values or raw pixel shadows.
- Keep files <300 lines. Split UI state into custom hooks before expanding components.
