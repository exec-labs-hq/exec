# Local Plans and Loops contracts

All renderer calls use `invokeFinite` with the 45-second watchdog. Account
identity comes from the native session and daemon account authority, never the
payload. Local Loop rows use the empty organization partition. Every project,
Run, workspace, Plan, notification, and continuation is owner-scoped.

## Definition save

`loop_save` accepts strict snake_case input with `action: create | update`.
Create requires `repository_id`, `name`, `goal`, `time_limit_seconds`, and an
optional nullable `schedule`; settings and Plan reference are optional.
Update requires `loop_id`, `expected_version`, `name`, `goal`, `state`,
`time_limit_seconds`, and the nullable schedule. State is `enabled | paused`.
The project cannot be changed by update. Stale versions return
`loop_version_conflict` and make no partial change.

`schedule: null` means manual. A schedule has sorted unique `times` (one to six
HH:MM values), a Monday-first seven-bit `weekdays` mask, and an IANA `timezone`.
Times persist in the chosen timezone, including aliases. Pursuit duration is
60..28800 seconds and leaves a ten-minute margin before the next scheduled
occurrence. Missed times are coalesced into durable inbox facts.

`settings` uses camelCase: nullable `harnessId`, `modelId`, `effort`,
`planPolicy: agent | none`, and `deleteWorkspaceOnAchieved`. Defaults are agent
planning and safe cleanup enabled. Null model and effort mean agent defaults.
An omitted settings object on update preserves every saved setting. Only
managed agents with verified internal MCP support may execute Loops; an
unavailable selection is preserved and reported, never replaced silently.

`plan_ref` names an existing owned Project Plan folder with `planPolicy: none`.
An omitted update reference preserves the previous one; explicit null clears
it. Existing Plan files are validated through the owner-scoped Plans API and
copied safely into the new worktree. Continuations preserve local checklist
progress. `agent` creates a Plan first; `none` with null reference works without
one. Frozen start specifications carry these choices across later edits.

## Reads and execution

`loop_list` returns owned definitions with project name, settings, Plan
reference, version, optional schedule and latest Run metadata (`latestRunId`,
`latestRunPhase`, `latestRunNeedsHuman`, `latestRunVerdict`).
`loop_get` and `loop_run_list` return bounded cursor Run pages. Run records add
nullable `pursuitId`, `verdict`, and `verdictSummary` to the saved brief, phase,
outcome, attempt, conversation binding, and timestamps. `waitingOnPerson` is
true for a settled Run with a pause and no later Run that resumed its pursuit.
It describes the persisted pause even when resuming is currently unavailable.
History groups attempts by local day and retains older pages across invalidation.

`loop_run_start {loop_id, request_id}` is idempotent and admits at most one live
pursuit. `loop_run_get {loop_id, run_id}` returns the immutable report, pause
facts, saved events, Resume state and owned workspace binding. Its `run.verdict`
is `achieved`, `continue`, `blocked`, or null. The nullable `summary` is the
agent's recap for `achieved`, the handoff note for `continue`, and the agent's
question for `blocked`. A blocked Run's optional markdown report can describe
progress while the question is still open. Plan progress comes from
`loop_status` and child facts from `run_list_workers`. Resume and answer commands
validate the exact paused pursuit and deduplicate the request ID.
`loops/run/<loopId>/<runId>` opens a Run directly; malformed routes fall back to
Loops. Workspace navigation requires a live bound conversation. A settled
kept worktree stays available from Run history and the sidebar.

`load_workspace` adds optional flat `loopId`, `loopName`, `loopRunId`,
`loopRunPhase`, and `loopNeedsHuman` metadata on owned worktree rows. Renderer
refreshes are account-epoch guarded and single-flight. Paused rows open their
Run; active or retained workspaces carry a Loop mark.

`get_harness_models` accepts exactly one of `thread_id` or `repository_id`, plus
`harness_id`. Project discovery checks the owned live root and creates no
hidden workspace. Harness inventory adds `supportsLoops` from the same native
eligibility rule used during admission.

## Inbox and native activation

Loop facts save a bounded, redacted `display` object: `title`, `inboxBody`, and
`nativeBody`. Inbox and helper read that snapshot. Before a durable claim,
the daemon asks its authenticated helper for authorization readiness using
`{"version":1,"request":"readiness"}`. The one fixed response status is
`ready`, `pending`, `denied`, or `unavailable`. Pending and denied defer without
claiming or submitting; status observations are spaced by at least one second
and never repeat the helper's launch-time permission prompt. Ready is checked
on every claim pass so permission changes in OS settings remain visible.
Unavailable or malformed replies fail closed before a claim and report helper
unavailability. Socket connectivity alone never authorizes a banner.

Once ready, a delivery pass claims at most one unread, unresolved, recent
banner for the active account before its OS attempt. Uncertain delivery
consumes the claim; the inbox remains durable. No stale banner burst or blind
OS retry occurs after restart. Daemon and helper ship together; an older helper
that lacks readiness support cannot admit a new daemon's banner claim.

`exec_resolve_notification_target {notification_id}` resolves the owned fact
at click time to `loop_run`, `loop`, or `loops_index` with a notice. Deleted
projects or Loops go to the index without creating workspaces. Archived Run
history can be viewed; Resume remains unavailable for archived definitions.

The signed helper carries only `exec://notification/open?id=<opaqueId>`.
Native URL callbacks enqueue at most eight IDs and perform no authentication,
DB access, or blocking work. Warm activation emits
`exec://notification-activation {id}`. The authenticated Console drains
`take_notification_activation`, then resolves each ID using its current account
and epoch. Cold activation waits for sign-in. Foreign/stale clicks cannot
navigate or resume another account's work.

## Durable agent cleanup

A stop pass visits at most five saved requests using a fair cursor. Each owned
Loop Run has at most five native close attempts per daemon lifetime. The Store
reserves each attempt before native IO, so uncertain responses consume the
budget. Exhaustion produces one owned `close_failed` inbox fact and timeline
entry without changing the Run's verdict, report, pause, or Resume eligibility.
The exact stop request stays pending until cleanup is confirmed.

A successful native acknowledgement is retained before finalizing saved state.
Confirmed stops retry database updates without another native close. A bounded
five-slot cache preserves live acknowledgements if their durable write fails;
when it is full, additional closes wait. A daemon restart gives unconfirmed
stops a new finite budget and reuses saved confirmations for database cleanup.
Reopening the Console alone does not reset this daemon lifetime.

The private counter and confirmation share one saved event. Every event-pruning
path preserves that row and the first cleanup fact within the existing 200-row
budget. Run-page reads exclude private metadata before applying their limit.
Reconciliation keeps the cleanup fact active until the exact owned stop closes,
including tombstoned projects, and then resolves it.

## Process lifecycle and schema

Packaged execd has one owner per private data root and runs independently under
launchd. Console quit detaches its connection. Native account publication uses
a private credential and durable epoch fence; wire principals only attest the
already-active account. Sign-out revokes starts and conversation capabilities.

Each engine and boot writer has an owned stop token. Shutdown signals all lanes,
shares a five-second join deadline, closes the Store under its exclusive lock,
and checkpoints SQLite before writing a clean marker. An unjoined writer or
busy checkpoint cannot produce a clean marker. Recovery runs before scheduling
or starting work and distinguishes a prior quit from an unexpected stop.

Core local schema is V66. V65 is the last Loop migration. V66 replaces the
orchestration ledger with the Swarm ledger, discarding the rows of the earlier
design that never shipped, and gives each Run a message counter and an item
budget. Cloud migration 000027 is a compatibility
checkpoint: this release removes cloud Loop readers and writers, but retains
the tables and rows for older API instances and application rollback. Up and
Down change no schema or data. Physical table removal requires a later
numbered migration after older instances are drained, the rollback window is
closed, and data retention/restore is approved. See `services/api/README.md`.
This migration is verified only in disposable Postgres. Public MCP clients
remain outside core scope.
