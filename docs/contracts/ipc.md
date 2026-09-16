# Interface Contract: Tauri Desktop IPC

Interface contracts governing commands invoked between `apps/desktop/ui/platform/tauri/` and `apps/desktop/src-tauri/`.

## Command Envelope Convention

Frontend request via `invokeFinite<T>`:
```ts
invokeFinite<T>(commandName: string, payload?: Record<string, unknown>): Promise<T>
```

### Domain Endpoints

| Domain | Tauri Command Prefix | Rust Handler Module | Frontend Platform Client |
| :--- | :--- | :--- | :--- |
| **Projects** | `projects_*` | `src-tauri/src/projects/` | `ui/platform/tauri/projects/` |
| **Terminal** | `terminal_*` | `src-tauri/src/terminal/` | `ui/platform/tauri/terminal/` |
| **Harness** | `harness_*` | `src-tauri/src/harness_host/` | `ui/platform/tauri/harness/` |
| **Files** | `fs_*` | `src-tauri/src/fs/` | `ui/platform/tauri/files/` |
| **Git** | `git_*` | `src-tauri/src/git/` | `ui/platform/tauri/git/` |
| **Auth** | `auth_*` | `src-tauri/src/auth/` | `ui/platform/tauri/auth.ts` |
| **Voice** | `voice_*` | `src-tauri/src/voice_input/` | `ui/platform/tauri/voice.ts` |
| **Memory** | `memory_*` | `src-tauri/src/memory/` | `ui/platform/tauri/memory.ts` |

### Modification Rule
When altering an IPC signature:
1. Update Rust command handler and protocol DTO in `src-tauri/crates/exec-protocol/`.
2. Update frontend TypeScript interface in `apps/desktop/ui/platform/tauri/<domain>/`.
3. Run `npm --prefix apps/desktop run typecheck` and `cd apps/desktop/src-tauri && cargo test`.
