# Interface Contract: Event Stream & Push Notifications

Event contracts emitted from background daemons, Tauri host, and Go API to the frontend UI.

## Event Channels

1. **`harness:event`**: Streaming coding harness turn events (`text_delta`, `tool_call`, `tool_result`, `turn_finished`).
2. **`voice:state`**: Voice activity state changes (`listening`, `transcribing`, `error`, `idle`).
3. **`service:health`**: Daemon and gateway connectivity heartbeats.
4. **`workspace:change`**: File tree change events pushed from host file watcher.

Frontend listeners use typed subscriptions via `ui/platform/tauri/events.ts`.

`artifact://renamed` carries `{threadId, artifactId, slug, draft, title}` to the Console and detached workspace tabs after the artifact manifest is saved. It changes the display title without minting an artifact version.

`exec://orchestration-changed` carries only `{threadId}` and asks the Console to re-read its owned Run snapshot.
Fresh delegation emits it after admission commits, including queued work, before worker startup can block.
Refusals and unchanged replays emit no admission notice. Existing worker start, state-change and completion notices continue to use the same event.

## Exec Studio events

### 2.1 Events (Rust -> UI)

| Event | Exact UI payload |
|---|---|
| `studio://sync` | `{projectId, update, origin, clientId?}` |
| `studio://saved` | `{projectId, at}` |
| `studio://save-failed` | `{projectId, message}` |
| `studio://conflict` | `{projectId, conflict: StudioConflictState}` |
| `studio://history` | `{projectId, clientId, history: StudioHistoryState}` |
| `studio://project-state` | `{projectId, state: "missing"}` |
| `studio://generation` | `{projectId, generationId, state, done, total, model, runId?}` |
| `studio://run` | `{projectId, runId, phase}` |
| `studio://run-activity` | `{projectId, runId, callId, tool, effect, state: "started" \| "finished"}` |
| `studio://host` | `{state: "starting"|"ready"|"restarting"|"failed"}` |
| `studio://retired` | `{}`; native account-epoch retirement, Console only |
| `studio://agent-opened` | `{projectId, slug, threadId}` |
| `studio://file-operation` | `{projectId, operationToken, kind: "import"|"export_png"|"export_fig"|"duplicate_canvas", status: StudioFileOperationStatus}` |
| `studio://drop` | `{dropToken, x, y}` (Console client coordinates in CSS pixels; paths stay native) |
| `studio://derived` | `{projectId, hash, recipe: "poster-v1"|"sprite-v1"|"peaks-v1"|"proxy-v1", state: "queued"|"ready"|"failed"}` |
| `studio://export` | `{jobId, state, pct, error?, output?}` (at most 4 progress events per second; `output` carries a `media_registry` viewer capability handle, never a filesystem path) |

Each is added to `docs/contracts/events.md` and `ui/platform/tauri/event-contract.ts`.
The outer `clientId` marks only actual UI `sync.push` echoes. Native person
mutations omit it and reach every bound replica. `origin.clientId` remains for
person history ownership and never suppresses native edits. History events
target only the owning client/account epoch; stale revisions are ignored.
Conflict state is included in the initial open response and published again after
external change/resolution, including empty state. A native watcher detecting the
whole project missing emits project-state; indexed-page deletion is a recoverable
file error. File hashes and font/blob paths remain native-only. File-operation
events go only to the bound Console/account epoch and emit once on terminal result.

Native emits `studio://retired` directly after fencing a changed account epoch,
before waiting for cleanup. Same-user session/role transitions emit it; token
refresh with an unchanged epoch does not. It carries no identity, path or grant
and bypasses old-generation host-event filtering. The single Studio provider
subscribes before open, disposes all current/opening replicas and admitted queues,
clears the central Canvas focus pin, and fences late completions. Old bytes must
not replay after account retirement, even when the React user id is unchanged.

Native OS Drop callbacks retain selected paths behind a random UUID capability
bound to the Console and local authenticated epoch, then publish only
`studio://drop`. Coordinates are normalized to CSS pixels for the receiving
window. At most 16 unconsumed tokens exist, each with at most 64 paths of at most
4,096 UTF-8 bytes; tokens expire after 30 seconds and are consumed once by a
checked project/client import. Account/window teardown clears them. The UI picks
the Canvas under the drop point and converts that point to scene coordinates;
native repeats account, project and client checks before file access. Capacity
refuses new tokens rather than evicting live ones. OS callbacks only capture
bounded metadata and queue the event; file reads run outside callbacks.

### Native Canvas harness cleanup

The authenticated native event channel adds `canvas_harness_cleanup` with exact
payload `{thread_id,project_id,run_id,session_id,account_epoch,state}`, where state
is `"pending"` or `"retired"`. Pending means a canceled/expired startup has its
grant revoked while actual closure remains unconfirmed. Retired means correlated
close confirmed or the owning Host epoch died. Each startup owner emits at most
one of each, only to the current native subscriber for its captured account.

Native Studio state checks the project/run/account binding and updates its run
progress. The payload is not forwarded verbatim to the renderer and contains no
token, path or agent output. Existing scoped Harness events keep their envelope.
Canonical Exec Canvas contracts section 12.4 owns the cleanup lifetime rules.

S11/S12 `studio://generation` adds the authoritative generation record's model
and optional runId to its existing progress fields. Native validates the exact
keys, known state, safe integers 0 <= done <= total <=4, nonblank model of at
most 256 UTF-8 bytes and current project/connection authority before forwarding
or waking a status waiter. Person generations omit runId. Notifications are
hints; status always re-reads the authoritative record.

The native Canvas tool provider emits `studio://run-activity` around admitted
work, deriving identity only from the daemon-verified Canvas principal and
retained call id, and tool/effect only from its nineteen descriptor table.
Other principals emit nothing. Effect is read/write/external; state is
started/finished. UI phase derivation admits only the exact project/run and
uses local receipt order, with no cross-stream ordering claim. No credential,
image bytes, paths, agent output or cost estimate is added. Canonical Canvas
contracts sections 4.3 and 13 own these events.
