# Reliable Delegation and Orchestration

## Purpose

This document is the implementation contract for reliable delegated coding work in Exec.
It is written for the agent or engineer who will make the next change.
It describes the product behavior, ownership boundaries, durable state, launch protocol, and verification required before delegation may be called reliable.

It applies to managed chats and terminal agents.
It applies only to coding agents a person has enabled in Agent Settings and that Exec has verified as eligible to receive delegated work.
It does not require every installed or catalogued coding agent to support delegation.

## Reference inputs

Two repositories informed this design.
They are reference material only.
Do not import their code or make Exec depend on either project.

| Reference | Verified mechanism worth adopting | Do not copy |
| --- | --- | --- |
| Agent Orchestrator | The daemon persists and prepares a worker before provider launch, keeps orchestration instructions separate from the task, uses provider-specific prompt delivery, and observes durable lifecycle facts through a non-durable, deadline-bounded, revision-fenced readiness recovery (`status_readiness.go`). | Its unauthenticated loopback control plane and unconditional worktree isolation. |
| OpenMausBot | Its live delegation code (`server/delegations.ts`, `server/peer-roster.ts`) has a durable bounded queue, a two-set re-entrant drain guard that prevents duplicate drains and lost redrains, drain-time revalidation after a human wait, boot-time queue-window renewal, bounded terminal receipts, an adapter-reported activity signal distinct from busy, and a structural depth cap that never mounts the delegate tool on a max-depth worker. | Its bot-to-bot local trust model and its proposed task-board plan as if it were shipped code. |

OpenMausBot's `server/delegations.ts` and `server/peer-roster.ts` are implemented references.
Its delegation task-board document is a useful design proposal, not evidence of a production implementation in that checkout.

## Product contract

The user-visible promise is simple.

```text
An enabled eligible coding agent can be chosen for delegated work.
A delegated task has one durable identity, one current attempt, and exactly one terminal outcome.
The parent receives an explicit result, failure, cancellation, or question.
The Console never claims progress that the system cannot substantiate.
```

An agent is eligible for a delegated worker only when all of the following are true.

```text
eligible(agent, role, user, workspace) =
  enabled_in_agent_settings
  AND installed_or_managed_ready
  AND adapter_has_delegated_launch_profile
  AND role_allows_agent
  AND workspace_policy_allows_task

startable_now(worker) =
  eligible(selected_agent, role, user, workspace)
  AND current_capacity_allows_start
```

`enabled_in_agent_settings` is an authorization boundary, not merely a composer visibility preference.
The daemon evaluates this predicate for every catalog, start, retry, and nested-delegation request.
The UI displays the daemon's answer and never reconstructs eligibility itself.

An enabled agent that lacks a viable delegated-launch profile is shown as unavailable for delegation with a concrete reason.
Exec must not silently substitute another provider unless the role's configured fallback policy permits it and the parent requested fallback.

Disabling an agent prevents new starts and retries immediately.
It does not silently kill work already admitted.
The user or parent must explicitly stop active work.

## Non-goals

Vendor-native subagents are not Exec workers.
Codex `spawnAgent`, Antigravity `agy`, and comparable provider mechanisms may be observed as provider activity, but they must not create an Exec worker card, consume Exec worker capacity, or determine parent completion.

The initial release does not support uncontrolled recursive delegation.
The safe initial depth is one parent-to-worker hop.
A later planner-to-worker hop requires an explicit role grant, a depth limit, concurrency budget, and regression coverage.

The system does not promise exactly-once process execution.
It promises at-least-once launch attempts protected by idempotency and exactly one durable terminal settlement per worker attempt generation.

## Architecture

```text
                    Agent Settings
                          |
                          v
                 Delegation eligibility
                          |
parent coding agent --> execctl catalog/start/report/ask/stop
                          |
                          v
                  execd admission service
          durable run + worker + attempt + generation
                          |
                          v
              unified delegated-worker launcher
             /                                 \
            v                                   v
   Managed Harness Host                    Supervised PTY
            |                                   |
            +----------- lifecycle events -------+
                          |
                          v
          durable attempt facts and parent mailbox
                          |
                          v
         Console cards, worker tabs, parent wake-up
```

The control plane owns delegation.
The coding agent requests an operation, but it never creates an untracked child process or decides whether a provider is eligible.

Managed and terminal workers have different runtime controllers.
They share admission, identity, capability issuance, state transitions, parent messaging, cancellation guarantees, and UI projection.

## Required durable model

Extend the existing orchestration run, worker, and attempt records rather than introducing a parallel task store.
Every record below is owned by the local SQLite ledger and updated transactionally.

```text
DelegationGroup
  id, parent_conversation_id, parent_turn_id, root_generation
  created_at, policy_snapshot, max_children, state

DelegatedWorker
  worker_id, group_id, parent_worker_id?, role_id
  requested_agent_id?, selected_agent_id, interface_mode
  title, task_digest, workspace_policy, depth
  state, current_generation, created_at, updated_at

WorkerAttempt
  worker_id, generation, idempotency_key
  admission_at, launch_at, runtime_handle, pty_id?, conversation_id?
  capability_id, selected_agent_id, prompt_delivery_kind
  state, terminal_reason?, started_at?, settled_at?

ParentMailboxEntry
  entry_id, worker_id, generation, sequence
  kind = started | progress | question | report | terminal
  payload_digest, created_at, delivered_at?, acknowledged_at?
```

The full task text and report content are stored only where existing transcript and ledger retention policy permits them.
Cards and list views use bounded summaries and stable identifiers.

`worker_id` identifies logical work across retries.
`generation` fences every runtime event, capability, terminal settlement, and retry.
A late event for an earlier generation is ignored and audited.

Worker-attempt terminal states are `succeeded`, `failed`, `cancelled`, and `expired`.
No attempt may transition from a terminal state back to a non-terminal state.
A logical worker may create a higher-generation attempt through the explicit retry policy.
Duplicate terminal events are idempotent and retain the first terminal reason.

## State machine

```text
queued -> preparing -> starting -> running -> reporting -> succeeded
                    |             |          |          +----> failed
                    |             |          |          +----> cancelled
                    |             |          |          +----> expired
                    |             |          v
                    |             +--> waiting_on_user
                    |                       |
                    +-----------------------+--> running or failed

Every non-terminal state -> cancelled
Every queued state that cannot be admitted before its deadline -> expired
```

`waiting_on_user` is an observed state with an actionable question or approval identifier.
It is not a synonym for running.
`no_signal` is an observation quality fact, not a terminal inference.

The Console must not render "Catching up on recent activity" or an equivalent indefinite status.
Reconciliation runs in the background and updates durable facts.
The visible state is one of a known launch phase, real recent activity, `waiting_on_user`, a concrete terminal outcome, or a recoverable `not responding` state with a next action.

## Admission and launch transaction

The daemon exposes one internal operation, conceptually `start_delegated_worker`.
The managed and terminal entry points call it rather than owning separate policy paths.

```text
1. Authenticate the caller capability.
2. Revalidate parent liveness, generation, depth, and parent permission.
3. Resolve eligible agents from current Settings and the selected role.
4. Apply capacity, budget, workspace, and write-lease policy.
5. Persist the DelegationGroup, worker, and generation-one attempt.
6. Reserve the agent capacity and bind the intended runtime slot.
7. Mint a scoped capability only for the persisted worker generation.
8. Prepare the selected provider's launch specification.
9. Start the managed harness or supervised PTY.
10. Bind the returned conversation or PTY handle to the existing attempt.
11. Persist `running` and emit `started` to the parent mailbox.
12. On every failure, settle the persisted attempt once, release reservations, revoke the capability, and emit a terminal mailbox entry.
```

The caller supplies an idempotency key unique to the intended worker start.
A duplicate request returns the existing worker and attempt rather than creating another child.

The database commit happens before capability injection or process launch.
Capability minting failure settles the admitted attempt as failed before returning an error.
Launch failure revokes the capability and settles the same generation before trying an allowed fallback candidate.

Fallback begins a new generation only when a process was actually started and then failed.
A pre-start candidate failure may use the same logical admission with a recorded candidate failure, because no workspace mutation has occurred.

## Provider adapter contract

Each delegable provider implements a `DelegatedLaunchProfile`.
No generic terminal write is considered a prompt-delivery protocol.

```text
DelegatedLaunchProfile {
  agent_id
  interface_modes: managed | terminal
  readiness_probe
  launch_command_builder
  prompt_delivery: in_command | after_ready | provider_custom
  ready_signal
  ready_timeout
  capability_environment_policy
  interrupt_and_stop
  native_subagent_policy
}
```

`in_command` passes the opening task through the provider's documented launch interface.
`after_ready` waits for an adapter-specific ready signal with a bounded timeout, then writes the prompt once and records delivery.
`provider_custom` is permitted only when the adapter owns a deterministic delivery protocol and a fake-runtime test.

The profile also declares whether the provider receives the Exec capability, daemon endpoint, and `execctl` path unchanged.
Environment mutation by an adapter is tested explicitly.
This catches the class of defect where a valid root process launches but its child cannot call `execctl`.

For providers with native subagent tools, `native_subagent_policy` distinguishes supported provider-owned children from durable Exec workers.
Native children are allowed for short-lived task or context splitting and are projected inside their parent conversation.
They must not be classified as Exec workers or consume the parent turn lifecycle.
Durable, separately configured coding agents use Exec's control commands and have their own worker tabs.
The parent instructions tell the agent which mechanism matches the requested lifecycle, while known native-child notifications remain observable task activity rather than transcript failures.

## Parent mailbox and group coordination

A delegation group is the parent-owned inbox for all child workers started for one parent request.
It is the required fan-in path for parallel work.

```text
parent starts A, B, C in parallel
             |  |  |
             v  v  v
         durable worker attempts
             |  |  |
             +--+--+--> parent mailbox in sequence order
                           |
                           +--> one safe parent wake-up or next-turn delivery
```

Workers use explicit control operations to send a final report or ask a parent question.
The system must not scrape arbitrary terminal output to infer a final answer.

`report` requires a bounded summary, optional artifact references, and the current worker generation.
`ask` creates a durable question entry, moves the worker to `waiting_on_user` or `waiting_on_parent`, and records who may answer it.
`terminal` records the final state even if no report was supplied.

The parent receives no more than one scheduled wake-up for a mailbox burst.
If the parent is active, events remain in the mailbox until its current turn reaches a safe delivery point.
If the parent is idle, a bounded wake-up gives it the new result or failure.
Wake-up failure records a visible recovery action and does not re-run a completed worker.

Mailbox entries and terminal receipts are bounded by count and retention age.
Pruning never removes the durable terminal state of an active orchestration run.

## Capacity, queueing, and deadlines

Admission distinguishes permanent refusal from temporary backpressure.

| Condition | Outcome |
| --- | --- |
| Agent disabled, uninstalled, unsupported, or not role-eligible | Refuse immediately with an actionable reason. |
| Invalid role identifier | Refuse immediately and return the enabled valid role identifiers. |
| Per-agent, per-parent, or workspace write capacity exhausted | Persist a bounded queued worker. |
| Queue deadline reached while capacity remains unavailable | Settle as `expired` and notify the parent mailbox. |
| Parent revoked, stopped, or deleted before launch | Settle as `cancelled` and revoke any reservation. |

Queue checks revalidate Settings, authorization, workspace policy, and capacity immediately before launch.
A queue item is never authority to launch after its parent has stopped or its agent was disabled.

Use one `can_start_now` predicate for queue draining, expiry, and visible status.
The expiry path and launch path must not disagree about whether a worker could start at that instant.

The first release should use conservative limits configured in daemon policy.
At a minimum it needs a per-parent fan-out limit, a per-agent concurrent-worker limit, a per-workspace mutating-worker limit, a queue length limit, and a wall-clock queue deadline.
These limits fail closed with a specific error or terminal receipt.

## Workspace policy

Read-only investigation may run in the parent's shared worktree when no process writes.
Disjoint writes require a durable write lease.
Overlapping writes, untrusted code, or independently reviewable changes require isolation such as a worktree or container.

The workspace policy is decided by daemon admission and persisted on the worker.
An adapter cannot bypass it through a provider command or a native child process.

## Capability and security contract

Exec keeps its signed, scoped local delegation capability.
It must not adopt Agent Orchestrator's unauthenticated local control plane.

```text
Capability claims
  user_id
  parent conversation or worker identity
  worker_id and generation
  run or delegation group identity
  allowed operations
  may_delegate flag
  expiry
```

Every daemon command authenticates the capability and rechecks its stored grant.
The daemon revokes a worker's capability on terminal settlement.
Stopping a parent recursively revokes all child grants and cancels queued children.

Child capability issuance happens only after durable admission succeeds.
The capability cannot authorize a different parent, worker, generation, or conversation.

## Control surface

`execctl` is a thin authenticated client to execd.
It does not choose providers, access SQLite, or implement lifecycle policy.

The delegated-worker command set is:

```text
execctl delegate catalog
execctl delegate start --role <role-id> --task <task> [--title <title>] [--agent <agent-id>] [--idempotency-key <key>]
execctl delegate status [--worker <worker-id>]
execctl delegate report --worker <worker-id> --generation <n> --summary <text> [--artifact <ref>]
execctl delegate ask --worker <worker-id> --generation <n> --question <text>
execctl delegate stop-self
execctl delegate stop --worker <worker-id>
```

`catalog` returns only agents enabled by the current user that are currently eligible for the requested context.
It returns canonical role IDs, supported interfaces, readiness reasons, and capacity information.

Every command has a structured response with a stable error code and a short human-readable explanation.
The generic text "the operation returned a terminal error" is prohibited for a validation or eligibility failure.

The generated orchestration instructions for every eligible parent contain only the documented command grammar and canonical role IDs.
They tell the parent to call `catalog` before choosing a role or agent.

## Lifecycle, cancellation, and reconciliation

Cancellation is a state transition, not a best-effort UI request.

```text
user or parent requests stop
  -> persist cancellation requested
  -> revoke worker capability
  -> terminate managed runtime or PTY process group
  -> wait under an independent bounded deadline
  -> persist cancelled or failed-to-stop with concrete evidence
  -> release capacity and deliver terminal mailbox entry
```

The stop deadline is independent from the caller's request lifetime.
A disconnected Console or a hung provider interrupt must not leave the parent turn permanently working.

The reaper observes runtime facts and never fabricates success or failure from silence alone.
It uses generation fencing and a broad-failure breaker.
If a host restart or probe outage makes many workers simultaneously unobservable, mark them `no_signal` and retry observation instead of mass-settling them as failed.

Reconciliation can materialize known terminal evidence from an adapter transcript.
It cannot use a transcript scan as the only source of a live turn's terminal settlement.

## Console requirements

Each Exec worker appears as one card and, when appropriate, one worker tab.
The card is driven only by durable worker and mailbox records.

```text
Investigator A       Running              Stop
Investigator B       Waiting on parent    Answer
Implementer C        Succeeded            Open report
```

The UI distinguishes `queued`, `starting`, `running`, `waiting_on_user`, `waiting_on_parent`, `not responding`, and each terminal state.
It never labels an unrecognized vendor notification as a failed task.

Vendor-native subagent events may appear in the parent transcript as neutral provider activity.
They never create a misleading Exec task card.

The parent report view contains the worker's result, artifact references, terminal reason, agent selection, and retry generation.
The user can open the worker tab or stop the worker from the card.

## Implementation order

Do not implement UI cards first.
Do not add per-provider ad hoc fixes outside the unified path.

1. Freeze the current failing live cases as end-to-end regression fixtures.
2. Make Agent Settings the daemon-owned eligibility source and add `delegate catalog`.
3. Introduce the unified admission and `DelegatedLaunchProfile` contract.
4. Route managed and terminal worker starts through that contract.
5. Add durable parent mailbox entries and `report` and `ask` commands.
6. Add bounded cancellation, reaper behavior, and generation-fenced terminal settlement.
7. Project the durable model into Console worker cards and tabs.
8. Remove obsolete generic loading and error paths, including the catching-up copy.
9. Enable agents gradually only after their adapter conformance suite and a live smoke test pass.

Each step starts with tests that fail on the old behavior.
No migration is complete while either the legacy start path or a parallel policy calculation remains reachable.

## Required regression matrix

Run the test matrix only for agents the user has enabled in Settings.
Provider fakes cover every supported profile in CI.
Live smoke tests cover each enabled installed provider before it is advertised as delegation-ready.

| Scenario | Required proof |
| --- | --- |
| Pi-style invalid role | `catalog` exposes canonical IDs and `start` returns a precise invalid-role response without creating a worker. |
| Parallel delegation | Three read-only workers start concurrently, receive distinct identities, publish reports, and the parent receives one fan-in result. |
| Terminal prompt after readiness | The provider reaches its prompt, receives exactly one task, and a timeout settles the attempt. |
| Managed child capability | The child has the daemon endpoint and scoped capability required for `catalog`, `report`, and `stop-self`. |
| Codex native `spawnAgent` | The event is neutral provider activity, cannot wedge the parent, and does not create an Exec worker. |
| Antigravity native `agy` | An untracked native child does not become an Exec worker or falsely satisfy a delegation request. |
| Agent disabled after queueing | Queued starts cancel before launch, while already admitted work remains explicitly controllable. |
| Parent cancellation | Every queued child is terminal, running processes receive bounded process-group teardown, and the parent reaches a terminal state. |
| Host restart and probe outage | Workers are reconciled with generation fencing and remain `no_signal` until evidence permits a terminal settlement. |
| Duplicate start and late events | Idempotency returns the original worker, and old-generation events have no effect. |
| UI copy | There is no "Catching up on recent activity" state and no generic unknown-provider failure card. |

The verification gate includes focused Rust store and daemon tests, Core adapter conformance tests, Desktop UI tests, and a packaged desktop replay for the enabled live providers.

## Reinforcements from the reference implementations

These concrete mechanisms are required by the strict review (`planning/reviews/2026-09-17-reliable-delegation-orchestration-review.md`).
They are proven in the reference repositories and named here so an implementer builds the mechanism, not only the outcome.
No Exec code depends on either repository.

### Parent mailbox drain concurrency

The mailbox drain must be re-entrant-safe, modeled on OpenMausBot `drainDelegations` and its `drainingThreads` plus `queuedRedrains` sets.

```text
at most one in-flight drain per parent run
a pending-redrain flag captured while a drain runs
snapshot the mailbox, iterate independently, one failure never stops the rest
recheck each entry is still live before acting on it
on completion, re-drain only for entries outside the drained snapshot
```

Re-draining a just-requeued entry inside the same snapshot is a tight respin loop and is prohibited.
The safe drain boundary is the parent turn settlement in `packages/core/src/harness-host/host.ts` `settleActiveTurn`.
Fan-in delivery is one more consumer of that single-writer latch, never a second scheduler that races the turn state machine.

### Non-durable, deadline-bounded, revision-fenced recovery

Reconciliation observation is not durable, modeled on agent-orchestrator `status_readiness.go`.
A new daemon epoch re-verifies every worker rather than trusting a stored recovery verdict.
Verification is bounded by a wall-clock deadline so a slow or unavailable provider cannot leave a surface in an indefinite state.
A monotonic revision counter fences any projection read concurrently with recovery so it cannot observe a half-updated state.
Within the deadline the visible state must reach `ready`, `unavailable`, or a recoverable `not responding` with a next action, never an indefinite catching-up label.

### Adapter-reported activity signal

`DelegatedLaunchProfile` adds a required `report_activity` output, modeled on OpenMausBot `peerStatus`.
It distinguishes mid-task work, parked on an approval, no signal, and dead.
The reaper consumes this signal and only falls back to silence handling when a provider genuinely cannot report it.
Silence alone is never evidence of success or failure.

### Boot-time queue-window renewal

On daemon start the queue re-anchors elapsed deadlines before the first drain, modeled on OpenMausBot `_loadPending`.
After a long downtime the whole backlog is past deadline, and a naive boot sweep would mass-expire it.
Renewal guarantees the first recovered worker cannot expire the remaining backlog.

### Revalidation after a human wait

When `waiting_on_user` resolves, which can be minutes or hours later, re-run the full eligibility, capacity, and workspace-policy gate before launching or resuming, modeled on OpenMausBot `processOne` post-approval rechecks.
Settings, capacity, or the worktree may have changed while the human was deciding.

### Structural depth cap

A max-depth worker capability is minted with `may_delegate = false` by construction, modeled on OpenMausBot never mounting the delegate tool on a depth-one worker.
A worker physically cannot delegate rather than being checked and rejected after the fact.

### Settled-at-birth liveness

A spinner or open activity chip is shown only when a specific durable record will definitely transition it.
Every other transient chip is born settled, modeled on OpenMausBot settling its queue chip at creation.
This is the direct fix for the live stuck `Working` chip that had no patch source.

### First-release numeric bounds

Record concrete defaults in daemon policy rather than leaving every limit as "bounded".
Reference defaults from OpenMausBot are a reasonable starting point: report and result max size 4000 characters, mailbox retention 100 entries and 48 hours, per-parent fan-out 4, queue deadline 24 hours.
Per-agent concurrency, per-workspace mutating concurrency, and every timeout also get explicit first-release values that fail closed.

## Affected Exec areas

The expected implementation crosses these boundaries.

```text
Agent Settings and inventory
  apps/desktop/ui/features/settings/agents/
  apps/desktop/src-tauri/crates/exec-domain/src/store/root/harnesses.rs

Admission, workers, terminal supervision, and persistence
  apps/desktop/src-tauri/crates/exec-domain/src/orchestration/
  apps/desktop/src-tauri/crates/exec-domain/src/store/orchestration/
  apps/desktop/src-tauri/crates/exec-domain/src/terminal_agents/
  apps/desktop/src-tauri/crates/exec-domain/src/pty/

Daemon capability and commands
  apps/desktop/src-tauri/crates/exec-daemon/src/delegation/
  apps/desktop/src-tauri/crates/exec-daemon/src/dispatch/orchestration/
  apps/desktop/src-tauri/crates/exec-cli/src/commands/delegate.rs

Managed harness adapters
  packages/core/src/harness-host/

Console projection
  apps/desktop/ui/features/orchestration/
  apps/desktop/ui/features/conversations/transcript/
```

## Completion definition

Delegation is complete only when the user can enable a supported coding agent in Settings, delegate a task to it from a parent, see a truthful worker lifecycle, receive a durable result or actionable failure, cancel it reliably, and repeat that flow after restart.

It is not complete because a prompt told an agent to use `execctl`.
It is not complete because a vendor created its own internal subagent.
It is not complete because unit tests pass while the packaged Console still leaves a parent turn working.
