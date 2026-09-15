# How Agent Orchestrator supervises terminal-based coding agents

Research date: 2026-09-14.

Repository examined: [Untrivial-ai/agent-orchestrator](https://github.com/Untrivial-ai/agent-orchestrator).

Method: DeepWiki MCP repository analysis, with the referenced public source paths checked where available.

## Short answer

Agent Orchestrator does not infer an agent's status merely because a terminal window is open or terminal bytes are still arriving.

It owns the agent's terminal runtime, records a durable session identity, and continuously combines three different kinds of evidence.

1. Runtime and exact-process probes answer whether the terminal host and its supervised workload are alive.
2. Agent hooks and native events report lifecycle transitions such as prompt submitted, permission requested, and turn stopped.
3. An adapter-specific terminal classifier can inspect the terminal's captured screen to repair a stale lifecycle state when it can positively recognise an idle prompt.

The daemon writes only durable facts to SQLite, broadcasts database changes through CDC and SSE, and derives the status label for the UI each time it is read.

```text
                    owned terminal runtime
 user -> tmux / ConPTY -> coding agent process
              |                 |
              |                 +-- hooks or native events -> ActivitySignal
              |
              +-- runtime/process probe -> RuntimeFacts
              +-- capture output -> adapter terminal classifier
                                         |
                                         v
                         Lifecycle Manager reduces evidence
                                         |
                                         v
                       SQLite durable facts and change log
                                         |
                                         v
                         CDC poller -> SSE -> desktop / CLI
                                         |
                                         v
                     Session service derives display status
```

## What the orchestrator actually owns

On Unix-like systems, a TUI session is created in a dedicated `tmux` session through the runtime adapter.

The adapter starts the agent command, retains a `RuntimeHandle`, can send input, attach a new PTY viewer, capture scrollback, and test whether the `tmux` session exists.

On Windows, the equivalent adapter uses a `pty-host` ConPTY sidecar and queries its status and ring buffer.

The session record stores the runtime handle and a launch or controller generation, so a result from a prior agent instance cannot settle a newly restarted session.

This ownership is the important enabler.

An external arbitrary terminal cannot be supervised reliably without a stable process or runtime handle, a way to inspect it, and a generation fence.

## The three evidence streams

| Question | Evidence producer | Cadence or timing | Durable result | Important meaning |
| --- | --- | --- | --- | --- |
| Is the terminal runtime alive? | `observe/reaper.Reaper` calls `Runtime.IsAlive`. | Every 5 seconds by default. | Runtime probe facts. | This says the `tmux` session or ConPTY host is reachable. |
| Is the exact launched workload alive? | The reaper optionally calls `SupervisedProcessInspector.IsSupervisedProcessAlive` with the session ID and `LaunchID`. | Alongside a successful runtime probe. | Workload probe facts, potentially `exited`. | This distinguishes an empty but still-live terminal from the agent process it used to host. |
| Is the agent working, waiting, or idle? | Native agent hooks first, plus `TerminalActivityDetector` only for adapters that implement it. | Hooks are event-driven. Stale activity is reconciled every 30 seconds after 2 minutes by default. | `activity_state` and its timestamp. | A state change is authoritative only when its producer has sufficient evidence. |
| Has the agent process exited? | Generic `agent-process supervise` wrapper when the adapter lacks its own exit detector. | On child-process exit. | An `exited` activity signal. | Exit is not equivalent to successful completion. |
| Did external delivery work pass? | `SCMObserver` polls GitHub PRs and checks. | Every 30 seconds according to the project documentation. | PR, check, and comment facts. | CI and merge outcome are separate from terminal activity. |

### 1. Runtime liveness is independent of UI attachment

For `tmux`, `Runtime.IsAlive` probes whether the named tmux session exists.

For ConPTY, `Runtime.IsAlive` asks the `pty-host` for status.

The terminal WebSocket and xterm view are not liveness proof.

If a viewer disconnects, the daemon detaches that viewer while the underlying tmux or ConPTY session continues and remains re-attachable.

This prevents a browser or desktop network interruption from being misreported as an agent crash.

### 2. The reaper treats uncertainty as uncertainty

The reaper samples non-terminated TUI sessions every five seconds by default.

It reports `ProbeAlive`, `ProbeDead`, or `ProbeFailed` facts to the Lifecycle Manager rather than updating the database directly.

A probe error becomes `ProbeFailed`, not dead or alive.

The Lifecycle Manager ignores inconclusive probes and only terminates when its guard conditions establish runtime death.

If at least five sessions appear dead in one pass and more than half of the observed sessions are affected, the reaper downgrades those deaths to failed probes.

That circuit breaker treats a mass failure as probable infrastructure or adapter failure instead of archiving the board.

For a live runtime with a dead exact supervised workload, the manager changes activity to `exited` without falsely declaring the runtime itself dead.

### 3. Hooks provide the primary working-state evidence

An adapter installs the hooks supported by its coding agent and maps the reported event to an `ActivitySignal`.

The signal can carry a state, timestamp, event name, agent session ID, launch ID, controller generation, tool-use identifiers, and handoff metadata.

The Lifecycle Manager rejects a signal from an older launch or the wrong controller generation.

For the Codex adapter, the documented mapping is:

| Agent event | Durable activity state | Notes |
| --- | --- | --- |
| `user-prompt-submit` | `active` | A turn was requested. |
| `stop` | `idle` | The hook says the turn stopped. |
| `permission-request` | `waiting_input` | AO needs an explicit decision or input. |
| supervised process exit | `exited` | Codex uses process supervision because it does not rely on a session-end hook. |
| `blocked` | not emitted by Codex | Codex reports permission prompts as `waiting_input`. |

Hooks are stronger evidence than a visual terminal guess because the agent itself emitted an event at the lifecycle boundary.

They are still not infallible because an agent can crash, lose authentication, or hit a provider error without sending its expected stop hook.

### 4. Terminal-output classification repairs stale hook state

The activity observer reads recent terminal output through the runtime's `GetOutput` method and asks the specific adapter whether that output proves a state change.

It is a reconciliation mechanism, not a generic semantic parser of ANSI terminal output.

The default observer runs every 30 seconds, waits until activity has been stale for more than two minutes, and reads the last 40 lines.

For Codex, the detector removes terminal escape sequences, examines the final twelve non-empty lines, refuses to call the agent idle when `esc to interrupt` is visible, and reports idle only when it sees the Codex composer marker (`›`) followed by the model-and-workspace footer containing ` · `.

Therefore the detector only makes the narrow claim "the terminal visibly shows an idle Codex composer", not "the task succeeded" or "no background work exists".

An adapter that does not implement `TerminalActivityDetector` receives no terminal-based stale-state repair.

That is a material limitation, not an implementation detail.

Recent project issue reports show how a hook-only adapter can remain `working` after an auth failure or network loss returns it to an interactive prompt without sending a stop hook.

## From observation to the status users see

The daemon follows an Observe -> Update -> Derive flow.

```text
Observe
  hook event, runtime probe, process exit, terminal classifier, or SCM poll
      |
      v
Update
  Lifecycle Manager validates identity and writes only changed durable facts
      |
      v
SQLite
  session.activity_state, activity timestamp, is_terminated,
  runtime handle and launch generation, plus PR and CI facts
      |
      v
Derive
  Session service combines facts into labels such as working, needs_input,
  ci_failed, merged, or terminated
```

The session table deliberately stores status-like facts rather than a mutable final UI label.

The two core status-like session facts are `activity_state` and `is_terminated`.

PRs, PR checks, and PR comments are separate durable records.

SQLite triggers append the committed change to a `change_log` table.

The CDC poller reads that log and the event broadcaster publishes updates to the frontend over SSE.

The UI renders the derived result and does not get to decide whether an agent is alive.

## Meanings that must not be conflated

| State or label | What AO can establish | What it cannot establish by itself |
| --- | --- | --- |
| Runtime alive | The terminal host can be contacted. | The coding agent is productive or its child workload is alive. |
| Workload alive | The generation-fenced supervised process is alive. | The agent is advancing its task or is not waiting on a network request. |
| `active` / working | A supported agent event asserted an active turn, or another supported state source did. | The task will succeed, tests pass, or a tool is presently executing. |
| `idle` | A stop event arrived, or a supported detector positively saw an idle composer. | The requested work is semantically complete. |
| `waiting_input` / needs input | The adapter reported a permission or input boundary. | It always distinguishes a permission dialog from every prompt-like terminal state. |
| `exited` / terminated | The supervised process or runtime met the lifecycle conditions for ending. | The implementation is correct or delivery succeeded. |
| `ci_failed` | SCM observation recorded failing PR checks. | Why the agent failed or whether its terminal is still working on the failure. |
| merged | SCM observation established a merged PR. | A process is still alive or all local cleanup is complete. |

The project specifically gives a merged PR priority over a generic terminated state when deriving the display label.

## What "what is it doing?" means in terminal mode

For a terminal-only harness, AO primarily knows process liveness, recent lifecycle events, terminal state markers, terminal output, and relevant repository or PR facts.

It does not turn arbitrary terminal redraw bytes into canonical structured conversation history or a provider-neutral account of tool calls.

That is intentional because a terminal screen is noisy, destructive, and adapter-specific.

For agents using the Agent Client Protocol in Chat mode, AO has richer semantic events such as message chunks, tool call IDs, titles, status, locations, raw input and output, plan updates, and session-information updates.

That structured semantic visibility is protocol-specific and should not be claimed for a plain terminal agent.

## Reliability protections worth copying

1. Keep terminal attachment separate from process ownership and liveness.
2. Fence every observation with a stable session ID plus a launch or controller generation.
3. Preserve `unknown` or failed probes as unknown instead of turning them into death.
4. Write raw, timestamped facts durably and derive presentation labels from them.
5. Use terminal parsing only for positive, narrow proofs and make it adapter-specific.
6. Treat process exit, agent-idle, task success, CI success, and merged delivery as distinct states.
7. Add a mass-failure circuit breaker before an observer can terminate many sessions from the same faulty dependency.
8. Ensure every terminal-based adapter either emits reliable lifecycle events or implements a tested stale-state detector.

## Practical answer for another terminal coding agent

To watch a terminal-based worker, launch it inside a runtime the orchestrator owns, such as tmux or a PTY host.

Persist the runtime handle, worker identity, and monotonically new launch generation before accepting worker status updates.

Run an independent liveness loop against the runtime and the exact supervised workload.

Accept native hooks or a structured agent protocol as the primary source for work state.

Use captured terminal output only as an adapter-specific fallback that can positively identify an idle prompt or a particular decision state.

Persist facts, publish their changes, and derive the dashboard badge instead of allowing the dashboard or a disconnected terminal client to dictate status.

If the orchestrator must know whether the requested task actually succeeded, require an explicit completion contract or independently verify an artifact such as tests, a git commit, a PR, CI checks, or a review result.

## Source map

- [DeepWiki repository overview](https://deepwiki.com/Untrivial-ai/agent-orchestrator) supplied the repository-level architecture and source routing for this research.
- [Runtime reaper](https://github.com/Untrivial-ai/agent-orchestrator/blob/main/backend/internal/observe/reaper/reaper.go) defines the five-second liveness loop, failed-probe handling, workload probe, and mass-death circuit breaker.
- [tmux runtime](https://github.com/Untrivial-ai/agent-orchestrator/blob/main/backend/internal/adapters/runtime/tmux/tmux.go) implements Unix terminal ownership, output capture, attachment, runtime probing, and fenced runtime support.
- [Codex terminal activity detector](https://github.com/Untrivial-ai/agent-orchestrator/blob/main/backend/internal/adapters/agent/codex/terminal_activity.go) defines the positive idle-composer test.
- [Codex adapter](https://github.com/Untrivial-ai/agent-orchestrator/blob/main/backend/internal/adapters/agent/codex/codex.go) documents Codex activity and blocking capabilities.
- [Activity observer](https://github.com/Untrivial-ai/agent-orchestrator/blob/main/backend/internal/observe/activity/observer.go) performs stale-state terminal reconciliation through `TerminalActivityDetector`.
- [Lifecycle Manager](https://github.com/Untrivial-ai/agent-orchestrator/blob/main/backend/internal/lifecycle/manager.go) validates fences and reduces activity and liveness facts into durable session state.
- [Status contract](https://github.com/Untrivial-ai/agent-orchestrator/blob/main/backend/pkg/contract/status.go) contains the facts and derived display-status contract.
- [Repository architecture document](https://github.com/Untrivial-ai/agent-orchestrator/blob/main/docs/architecture.md) describes the Observe -> Update -> Derive and CDC model.
- [Known hook-only failure mode](https://github.com/Untrivial-ai/agent-orchestrator/issues/4142) illustrates why terminal output reconciliation matters when a terminal agent does not emit its stop hook.
