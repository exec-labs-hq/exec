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

### Native Clerk persistence

Clerk token-cache commands accept only `__clerk_client_jwt`. Read, save and explicit
clear commands also take `publishable_key`; save additionally takes `auth_epoch`.
These commands use snake_case argument names. The key's exact HTTPS host scopes
the credential and binds the process.
`get_clerk_auth_epoch` returns the current native lifecycle epoch. Callers capture it
before requesting a Clerk token or starting a Frontend API request.

`sync_clerk_session` includes `session.auth_epoch`. `clerk_fapi_request` includes
`request.authEpoch` alongside its existing camelCase request fields. Native code
rejects superseded results before publishing account authority or saving credentials.
Native FAPI saves the response's restoration credential directly; renderer response
hooks do not write it again. Network operations retain the configured host, limits,
no-cookie behavior and bounded command watchdog.

`sign_out_clerk({ publishable_key })` fences old requests and clears the native
session, persisted account and saved credential before provider logout. It returns
the logout operation's epoch. `finish_clerk_sign_out({ auth_epoch })` completes
only that pending operation; an old or duplicate completion cannot clear a newer
session. A pending logout prevents new session publication or credential saves.
The renderer temporarily retains the previous client credential only for Clerk's
pinned session-removal routes. Those FAPI requests set `request.logout: true`;
native code validates the route and never persists their response credentials.
The internal epoch and logout headers are never forwarded to Clerk.

`clear_clerk_session({ auth_epoch, expected_user_id })` reconciles a loaded
signed-out webview without deleting a valid anonymous Clerk client. Its epoch and
previous user must still match; an initially signed-out window cannot erase a
different window's new session.
The UI's **Reset saved sign-in** action calls `sign_out_clerk` followed by
`finish_clerk_sign_out`, clearing both saved credentials and background account
authority. `clear_clerk_client_token` is the narrower explicit cache-clear command;
it is never an automatic network retry and is not the UI's full reset action.
Storage failures return structured `auth_storage_read`, `auth_storage_save`,
`auth_storage_delete` or `auth_storage_invalid` errors without credential contents.
Superseded work returns `auth_stale`.
Incomplete logout returns non-retryable `auth_logout_pending` with a finish-signout
action. Session synchronization stops its automatic retries until cleanup finishes.

### Checked memory writes

- Memory detail/list/candidate results carry an optional `read_ref` with token, revision and content hash.
- Update/archive/restore/approval forward the displayed reference and an operation ID.
- A stale write returns the typed `conflict` code; UI keeps the draft and requires an explicit fresh read.
- Fresh-read recovery presents current content before a separate deliberate save; it never silently retries the mutation.
- Memory detail also returns bounded `recovery_conflicts` for durable interrupted writes. `memory_conflict_resolve` takes the displayed `read_ref`, an `operation_id` and the fresh all-target `resolution_token`; its separate **Keep current files** action preserves the versions and cancels the old intent without applying its effects.
- Agent tools derive checkout context from the authenticated session and retain it across continuations.
- `memory_retrieve` and `memory_overview` use typed note contracts; historical search/get shapes retain adapters.
- Ownership health probes identify the spawned child; ordinary health remains available.
- See [memory storage and recovery](../architecture/memory.md) for authority, runtime schema and file preconditions.
