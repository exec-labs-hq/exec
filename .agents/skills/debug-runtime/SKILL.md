---
name: debug-runtime
description: Debug runtime faults, process panics, IPC timeouts, or daemon disconnections across Desktop, Core, and Services.
---

# Skill: Debug Runtime

Use when diagnosing runtime failures, unhandled promise rejections, IPC timeouts, or daemon crashes.

## Diagnostics Checklist

1. **Check System Diagnostics:**
   Inspect crash dumps in `~/.exec/diagnostics` or fatal records in SQLite.
2. **IPC Watchdog Timeouts:**
   If an IPC call fails with a 45-second timeout, inspect the Rust handler in `src-tauri/src/` for blocked sync calls or deadlocks on `Arc<RwLock<...>>`.
3. **WKWebView Probing:**
   If the failure is visual or event-dispatch related in the desktop app, use `.agents/skills/webview-ui-debugging/SKILL.md`.
4. **Isolated Node Probing:**
   If a TypeScript parser or data transformer fails, isolate and verify in `.agents/skills/node-repl-testing/SKILL.md`.
