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

### Modification Rule

`load_workspace` accepts an optional `include_archived: boolean` (default `false`).
When enabled, the owned workspace response includes active and archived repository
worktrees, excluding worktrees currently archiving and soft-deleted records.
Settings filters this response to archived worktrees; normal hydration remains active-only.

`start_delete_archived_worktree` accepts `{ thread_id: string }` and returns a
`remove_worktree` operation snapshot. Only the authenticated owner may permanently
delete an archived repository worktree. Cleanup removes its saved Git references,
Exec-owned chat records and private files, preserving the project repository and
shared coding-agent histories. Failed cleanup retains the archive for retry.

`load_tasks` accepts optional `archived: boolean` (default `false`). Archived
queries are owner-scoped and retain the existing bounded cursor pagination; they
never create or require a task execution folder. `start_delete_archived_task`
accepts `{ conversation_id: string }` and returns a supervised operation snapshot.
It removes only that archived task's Exec data, preserving its shared task scope.
Archive filters use explicit task/project kinds, never ID formats or numeric tests.

`start_restore_archived_worktree` accepts `{ thread_id: string }` and returns a
`create_worktree` operation snapshot. It restores the owned worktree at its
original path and branch from its saved archive commit, retaining its identity
and chats. Conflicting folders, moved references and missing snapshots are
preserved and reported as failures. A retry may settle an exact checkout whose
Git restore succeeded before its durable state update.
Startup cleanup preserves undeleted archived locations. If legacy cleanup
cleared one, restore recovers its exact path from a matching owned receipt and
checkpoints it before Git creation. Only a verified empty Exec runtime scaffold
may be moved aside into private, thread-owned storage; other existing files
remain untouched and block restoration.

`restore_archived_task` accepts `{ conversation_id: string }` and returns
`{ conversationId: string }`. It clears only the exact owned Task's archive
marker, retaining its conversation, provider binding, history and shared scope.
Restore and permanent deletion use the same exclusive lifecycle admission.
Unarchive does not automatically start coding turns; unfinished Runs remain
paused until explicitly continued. Successful UI restores refresh the active
sidebar collections through renderer-local invalidation.
Saved terminal agent tabs remain paused after unarchive. Process-local resume
tickets are never replayed from these tabs; the person resumes the correct
conversation through Agent sessions, which validates history and issues a fresh
ticket. Existing archives without saved tab metadata keep their native chats
and provider histories but cannot reconstruct their previous tab layout.

When altering an IPC signature:
1. Update Rust command handler and protocol DTO in `src-tauri/crates/exec-protocol/`.
2. Update frontend TypeScript interface in `apps/desktop/ui/platform/tauri/<domain>/`.
3. Run `npm --prefix apps/desktop run typecheck` and `cd apps/desktop/src-tauri && cargo test`.

Plans, local Loop definitions, Run navigation, harness discovery and native notification activation follow [the local Loop contract](loops.md).
