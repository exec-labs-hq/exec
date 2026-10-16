# Exec - Claude Code Instructions

@AGENTS.md

> Don't run all of the test cases all at the same time while checking or testing the feature. Instead, run specific test cases that you actually changed, you have actually created, or the files that you have actually changed. This will actually save a lot of time.

## Claude Code Specific Delta

### Subagent Specialists (`.claude/agents/`)
Delegate specialized reviews to Claude subagents when performing multi-file operations:
- `/architect`: Validate trust boundaries, modularity (<300L), and layer separation.
- `/tauri-reviewer`: Check Tauri IPC watchdogs (45s timeout), Rust panic safety, and memory concurrency.
- `/go-reviewer`: Check Go API gateway auth, context propagation, and SQL queries.
- `/integration-reviewer`: Audit blast radius against `docs/agent-context/dependency-map.md`.

### Slash Commands (`.claude/commands/`)
- `/verify`: Run subsystem verification gates.
- `/desktop-architecture`: Inspect folder roles and file placement tree.
- `/modularity`: Check line counts against the 300-line budget.
- `/security-check`: Audit for secret leaks or raw shell executions.

### Subsystem Directory Taxonomy (from @AGENTS.md)
Claude Code imports the entire `@AGENTS.md` contract above. When creating new files:
- **UI Shell & Layout:** `apps/desktop/ui/app/` (<250L)
- **UI Standalone Auth:** `apps/desktop/ui/auth/` (<200L)
- **UI Presentation Primitives:** `apps/desktop/ui/components/` (<150L, zero domain logic)
- **UI Shared Entities:** `apps/desktop/ui/entities/` (<100L models, zero UI)
- **UI Features (19 modules):** `apps/desktop/ui/features/<feature>/` (mandatory `public.ts` barrel, <200L components)
- **UI Platform Clients:** `apps/desktop/ui/platform/tauri/` (always `invokeFinite` 45s watchdog)
- **Harness & Voice Host:** `packages/core/src/harness-host/` or `voice-input/` (<250L)
- **Native Audio Engine:** `packages/engine/execd/src/` (<250L, never allocate in render callbacks)
- **Go Cloud API:** `services/api/internal/<domain>/` (<250L handler/service/repo)

### Verification & Testing
Don't run all of the test cases all at the same time while checking or testing the feature. Instead, run specific test cases that you actually changed, you have actually created, or the files that you have actually changed. This will actually save a lot of time.

### macOS Native Environment
Prepend to your shell environment when building or testing native Rust crates on macOS:
```bash
export PATH="$HOME/.cargo/bin:$PATH"
export LIBRARY_PATH="/Library/Developer/CommandLineTools/usr/lib/clang/21/lib/darwin:$LIBRARY_PATH"
```
