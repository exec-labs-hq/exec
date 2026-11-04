# Swarm Orchestration Contract

This contract covers every surface that starts, steers, and observes delegated coding work: the MCP tools on `exec-mcp-hub` and the Console IPC operations.
The architecture rules live in [`docs/architecture/delegation/README.md`](../architecture/delegation/README.md).
The full specification is the Swarm package under `planning/technical-prds/2026-10-20-swarm/`.
Tool wording for MCP clients is owned by [`docs/contracts/mcp.md`](mcp.md).

## Swarm switch

A chat starts with Swarm off and the person switches it on or off from the prompt box at any time.
The switch is a column of the chat, read again on every delegation, so it never goes stale in a token.
While it is off, `orchestration_delegate` is refused with `swarm_off`, and `orchestration_catalog` reports `swarm.enabled: false`.
Only a new start is refused: work already delegated keeps running and queued work still starts.
A scheduled loop is not a chat, so the switch does not apply to it, and agents below a chat follow that chat's switch.
The prompt box reads and writes the switch with the core operations `orchestration_get_swarm` and `orchestration_set_swarm`.

## MCP tools

All eight tools are served on `exec-mcp-hub` (`mcp.sock`).
Identity is proven by the session capability and is never a tool argument.

| Tool | Scope | Contract |
|---|---|---|
| `orchestration_catalog` | delegate | Whether Swarm is on for the chat (`swarm.enabled`, with a `reason` when it is not), ready roles and coding agents, and the room left to start more agents. Read it before the first delegation. `capacity.canStartManaged` is advice, not a reservation: it is true only when a terminal worker could start and a Host session has room, so it is false while the Host is full even though `canStartReadOnly` and `canStartMutating` (terminal workers, unchanged) stay true. It stays callable when Swarm is off. |
| `orchestration_delegate` | delegate | `items` holds `1..64` entries, all or nothing. Each item has a `task` and exactly one of `role` or `spec`. Optional: `name`, `title`, `agent`, `isolation`, `baseCommitSha`, `dependsOn`, `key`. `isolation` is `"shared"` (default) or `"worktree"`. `window` is `1..16`. A repeat with the same `key` and parameters returns the stored receipts. |
| `orchestration_send` | member | Hub-and-spoke message. `kind` is `status`, `question`, `answer`, `hint`, `directive`, or `result`. A `result` may carry `metrics` of at most 4096 UTF-8 bytes and is the only way a worker finishes. |
| `orchestration_status` | member | Cursor delta of messages and roster rows. Above 12 direct children it returns a per-state digest plus full rows for children that need attention. |
| `orchestration_report` | member | Reads a result that was kept whole. See [Reports](#reports). |
| `orchestration_wait` | member | Parks until a message arrives, in a dedicated pool of 256 that never takes an in-flight slot. One parked wait per session. |
| `orchestration_stop` | delegate | `mode` is `interrupt` or `stop`. Only a descendant may be targeted, never the caller. |
| `orchestration_lease` | delegate | `action` is `acquire`, `release`, `status`, or `promote`. `promote` takes `winnerPath`, applies the winner's changes to the caller's worktree, and prunes every isolated worktree. |

Limits: a message `text` is at most 4000 characters (a `result` may be up to 60000, see [Reports](#reports)), a `task` at most 16384 characters, and `spec.instructions` at most 4000 characters.
Values are policy constants in `exec-domain/src/orchestration/delegation_policy.rs`.

### Built-in worker roles

The catalog provides eight roles for work with software, documents, research, and other deliverables:

| Display name | Stable role ID | Purpose |
|---|---|---|
| Planner | `builtin_planner` | Break a request into a reviewable plan. |
| Builder | `builtin_implementer` | Create or update the requested files and deliverables. |
| Researcher | `builtin_investigator` | Gather evidence and answer focused questions. |
| Reviewer | `builtin_reviewer` | Inspect work for correctness, clarity, and risk. |
| Writer | `builtin_writer` | Draft and edit content for its audience. |
| Analyst | `builtin_analyst` | Analyze information, compare options, and explain conclusions. |
| Designer | `builtin_designer` | Design and prototype usable visual experiences. |
| Verifier | `builtin_verifier` | Check results with tests, calculations, and source evidence. |

Builder and Researcher retain the original Implementer and Investigator IDs and slugs.
Stored role snapshots keep their historical names; saved organization routes still override product defaults.
OpenCode is the default for new chats without a selected or remembered agent, and for file-changing roles.
Researcher, Reviewer, and Analyst retain read-only access and use agents that can enforce it; OpenCode currently cannot.
The catalog is a set of reusable jobs, not a limit on simultaneous workers.
New custom roles start with OpenCode and explicit Write access.

### Refusals

A refusal is a tool error with a stable `details.code` and never ends the session.
The complete table for agents is `failure-recovery.md` in the `exec-swarm-orchestrator` skill.
A contract test checks every code in that table against the Rust sources.

## Reports

A result longer than 2000 characters, the most a dependent starts with, is kept whole as a report.
A result may run to 60000 characters.
The message that announces it carries the whole text while that fits in 4000 characters, and otherwise the first part and the report's id.
A dependent's `INPUTS` carry the first 2000 characters, and when that is less than the whole they say how much and name the report.
`orchestration_report` reads it back a page at a time.

Storage is two tables of the same database as the ledger, so a result and its report commit together or not at all.
`orchestration_reports` holds what is listed and counted: Run, author, length, bytes, hash.
`orchestration_report_bodies` holds the text, so counting and listing never read it.
A report belongs to its Run and goes with it.
It is not a child of its message, because messages are pruned while the Run is going on and a dependent may read the report later.
It is written once and never changed.
A Run keeps at most 8 MiB of reports, and a result that would pass it is refused as a bad `text`, like one that is too long.

## Capability scopes

| Scope | Tools |
|---|---|
| `none` | No orchestration tool. Legacy Task threads, Canvas sessions, and sessions outside a tree. |
| `member` | `orchestration_send`, `orchestration_status`, `orchestration_wait`, `orchestration_report`. |
| `delegate` | Every orchestration tool. |
| `readback` | Only `orchestration_send`, so a finished worker can repeat its own result for ten minutes. |

### Personal Task chats

An owned Task conversation with explicit personal purpose receives Delegate access and one chat Run with budget 1000 in its own folder.
Legacy Task conversations remain ineligible, and connected user MCP sources remain excluded.
The existing Swarm switch gates new delegation without cancelling accepted work.

Personal worker views add optional `personalReceipt` and `waitingOn` fields.
A current explicit receipt becomes Ready only after native validation of its declared artifact references; fallback reports remain Finished without a report and unresolved files remain Partly finished.
Produced relative file paths belong in the structured result `artifacts` array.
`waitingOn` contains `kind` (`writer_busy` or `dependency_pending`) and optional native `workerId` and `title`.
These queue facts come from stored dependencies and the current file-ownership record, without changing dispatch or lease policy.

A personal worker with an unresolved outbound question parks without a fallback report or question timeout.
The first accepted owned human answer renews that exact current grant for at most 12 hours, preserving its role and permissions.
Replayed or refused answers cannot renew it, and revoked, closed, archived, foreign or old-generation grants stay invalid.
Detached resume rotates the secret within the renewed deadline.

Startup preserves eligible personal control roots on the same Run and generation, interrupts their stale open turns and revokes old process grants.
The existing lazy resume path issues fresh credentials when pending work wakes the chat.
A personal writer with uncertain prior changes stops with an interruption receipt instead of automatically repeating those changes.
Project and Loop recovery policies remain unchanged.

## Isolation modes

| Mode | Behavior |
|---|---|
| `shared` | Workers share the enclosing worktree. One writer at a time holds the write lease keyed by `parent_thread_id`. |
| `worktree` | RSI Swarm. Up to 4 copy-on-write child worktrees at `<worktrees_root>/.rsi/<run_id>/<worker_id>`. |

Worktree rules:

- `MAX_WORKTREE_DEPTH = 1`: only `/root` may start `worktree` workers, and a deeper caller gets `nested_worktree_not_allowed`.
- Each child receives `EXEC_WORKER_PORT_OFFSET` with a value from `+10` to `+40`.
- Promoting a winner or settling a run prunes every child worktree, so zero bytes remain.

## Console IPC operations

These are Tauri commands for the Console.
They are never reachable by an agent.

| Operation | Purpose |
|---|---|
| `orchestration_messages_list` | Page the Messages view of a thread. |
| `orchestration_send` | A person sends an order or answer to any agent. |
| `orchestration_children_page` | Keyset page of an agent's children by state. |
| `orchestration_save_adhoc_as_role` | Save an on-the-fly spec as a Settings role. |
| `orchestration_raise_run_budget` | Raise a run's item budget, up to 10,000. Only a person can. |
| `orchestration_thread_sessions` | Sessions that belong to a thread's tree. |
| `orchestration_thread_session_seen` | Mark a session as seen. |

The event `exec://orchestration-message` tells the Console that a message was appended.
Payload shapes are owned by [`docs/contracts/events.md`](events.md) and [`docs/contracts/ipc.md`](ipc.md).

## Prompt delivery

Three layers carry the rules, from shortest to longest:

1. MCP `initialize` instructions (`member` and `delegate`), each under 1200 bytes, in `exec-daemon/src/mcp/orchestration/instructions.rs`.
2. The code-built `EXEC WORKER BRIEF` and opening message in `exec-domain/src/orchestration/brief.rs`.
   A retried worker receives the same brief, rebuilt from stored facts.
3. The 10-file `exec-swarm-orchestrator` skill, published to agent skill folders.
   Exec withdraws only its own managed `exec-worker` and `exec-orchestrator` copies.

## Terminal agents and permission menus

A terminal worker is an agent CLI in its own PTY, and a CLI may stop at a menu that nobody is watching.
Exec handles the two menus a worker always meets, and surfaces every other one.

| Menu | What Exec does |
|---|---|
| The CLI asks before it calls a worker tool (`orchestration_status`, `orchestration_send`, `orchestration_wait`, `orchestration_report`) | Grants exactly those four in the CLI's own settings when it registers Exec's server. Only a process holding a worker's capability is shown them. The tools that start, stop or promote agents are not granted. |
| The CLI asks before it writes a file | Launches a worker whose role may change files in the CLI's accept-edits mode, for that launch only. Antigravity: `--mode accept-edits`. A read-only worker is launched as it is. |
| Anything else | Reads the screen, and when it is one of the CLI's known menus, shows the worker as waiting for a person and asks its parent. A waiting worker has no idle limit. |

A menu is read from the screen's last lines with the CLI's status footer ignored, because Antigravity draws that footer above the menu on some redraws and below its navigation hint on others.
A worker that is not waiting for a person is stopped after 10 minutes without output.

## Conformance vectors

Language-neutral cases live in `docs/contracts/orchestration-vectors/`:

- `address.json`
- `authority.json`
- `dispatcher.json`
- `role_resolver.json`

A second implementation of these rules must pass every case.

## Host capacity for managed workers

Coordinators need continuation headroom under the depth limit of 4.
Core enforces the physical cap of 32 across ready attachments and all pending startups.
Native admission estimates available slots from known ready and quarantined bindings plus managed startup reservations; an unknown Starting epoch queues new managed work.
An idle or waiting worker detached by the existing reaper no longer reserves an unused physical slot, and its eventual wake still passes Core's atomic limit.
An in-flight non-worker startup is backstopped by the typed Core `capacity_exhausted` error, which maps to `HARNESS_CAPACITY_CODE` (`harness_capacity_exhausted`).
A native bind that hits it defers the same worker, and a resume NAK keeps the worker resumable.
The catalog flag is advisory and adds no MCP method.
