# Failure Recovery: States, Error Codes, Retries, Stopping, and Cleanup

## Worker Lifecycle States

Every worker in `orchestration_status` has a deterministic state derived from SQLite:

| State | Meaning | What you should do |
|---|---|---|
| `queued` | Waiting for a running slot (`window_full`) or write lease (`writer_busy`) | Nothing; Exec starts it automatically when `waitingOn` frees. |
| `blocked` | Waiting for an item in its `dependsOn` list to finish | Nothing; starts automatically when dependencies finish `ok`. |
| `starting` | Admitted and spawning harness session or APFS child worktree | Wait via `orchestration_wait` or end your turn. |
| `running` | Actively executing a turn | Let it work, or send `hint` / `directive` if needed. |
| `asking` | Sent a `question` and is waiting for your decision | Answer with `orchestration_send(kind="answer", re="<id>")`. |
| `waiting` | A sub-orchestrator lead waiting on its own children | Nothing; it resumes when its children report. |
| `idle` | Turn ended without sending `kind="result"` | Exec nudges it once automatically, then records a `fallback` result. |
| `quiet` | Running with no output for longer than the quiet threshold | Send `directive` asking for status; if still stuck, `orchestration_stop`. |
| `finishing` | Sent `result`; Exec is confirming process exit before releasing its lease | Wait a moment for transition to `done`. |
| `done` | Settled with `outcome: "ok"` | Read its result summary, `metrics`, and `artifacts`. |
| `failed` | Settled with `outcome: "failed"` or exhausted retries | Read the worker's error message; fix, replace, or report honestly. |
| `stopped` | Stopped by you or the user via `orchestration_stop` | If shared worktree, inspect any partial file edits before replacing. |
| `expired` | Waited in the queue past the 24-hour deadline | Re-delegate only if still needed. |

## Complete Tool Error Code Reference (`details.code`)

A tool refusal (`isError: true`) is never fatal. Read `details.code`, adjust your call, and continue:

| Error Code | Retryable? | Meaning & Recovery Action |
|---|---|---|
| `delegation_disabled` | No | The user turned off `"Let a chat delegate work"` in Settings. Do the task yourself. |
| `rsi_swarm_disabled` | No | The user turned off `"Let workers race in isolated worktrees (RSI Swarm)"` in Settings. Use `isolation: "shared"` instead. |
| `nested_worktree_not_allowed` | No | You are inside an RSI child worktree (worktree depth 1) and requested `isolation: "worktree"`. Use `isolation: "shared"` instead. |
| `worktree_cohort_full` | Yes | More than `4` concurrent `isolation: "worktree"` workers are active under `/root`. Wait for the current RSI cohort to settle/promote, or reduce cohort size to `2..4`. |
| `invalid_base_commit` | No | `baseCommitSha` is not a valid commit in this repository, or was passed with `isolation: "shared"`. Fix or omit `baseCommitSha`. |
| `invalid_winner_path` | No | `orchestration_lease(action="promote")` named a path that is not a finished `isolation: "worktree"` child of yours. Wait for it to finish, or fix `winnerPath`. |
| `already_promoted` | No | A winner was already promoted for this round. Nothing more to do. |
| `promotion_conflict` | No | The winner's changes no longer fit your worktree. The winner's worktree is kept so you can inspect it or apply the change by hand. |
| `depth_exceeded` | No | You are at maximum tree depth (`4`). Complete the remaining work yourself. |
| `exceeds_parent` | No | Requested worker has higher authority than you (e.g., `mutating` child under a `read_only` parent). Lower `mutation` or `canDelegate`. |
| `run_budget_exceeded` | No | Batch exceeds `details.budgetLeft`. Submit a smaller batch that fits `budgetLeft` or ask the user to raise the run budget. |
| `queue_full` | Yes | Durable queue bound reached for this run. Wait for running items to drain before delegating more. |
| `no_eligible_agent` | No | No enabled, ready agent for that `role`. Pick another role or use `spec` with a ready agent from `orchestration_catalog`. |
| `agent_not_in_role` | No | The `agent` you named is not one of that `role`'s agents (`details.valid` lists them). Pick one of those, or leave `agent` out. |
| `agent_not_ready` | No | Named `agent` is not ready (`details.reason` explains why). Pick a `ready: true` agent from the catalog. |
| `unknown_role` | No | Role slug does not exist; choose from `details.valid` or use `spec`. |
| `unknown_model` | No | Model or effort not supported by that agent; choose from `details.valid` or omit `model`. |
| `invalid_spec` | No | A field in `spec` failed validation (`details.field`). Fix that field. |
| `duplicate_name` | No | A sibling already uses that `name`, or two identical items in one call lack distinct `name`/`key` values. |
| `cycle`, `unknown_dependency` | No | `dependsOn` forms a dependency cycle or references an unknown sibling name. Fix `dependsOn`. |
| `conflict` | No | Replay `key` was reused with different item parameters. Use a fresh `key`. |
| `prompt_too_large` | No | Combined brief + role + inputs + task exceeds launch limit (`32 KiB` managed, `16 KiB` terminal). Shorten `task` or `spec.instructions`. |
| `not_related` | No | Tried to message a sibling or an agent outside `Parent <-> Direct Child`. Send to `"parent"` instead. |
| `invalid_recipient` | No | `to` does not resolve to `"parent"`, `"children"`, or a valid child path. |
| `not_allowed_kind` | No | Message `kind` is not permitted for this direction (e.g., child sending `directive` to parent). |
| `person_only` | No | Terminal worker is at a permission prompt (`promptKind: "permission"`). Ask the user to Approve/Deny in Console. |
| `too_long_for_terminal` | No | `directive` or `answer` to an observed terminal worker exceeds `1000` chars. Shorten `text`. |
| `recipient_closed` | No | Target agent has already settled or stopped. Do not message it. |
| `already_settled` | No | Worker already sent its `result`. Do nothing. |
| `children_outstanding` | Yes | You tried to send a `result` while your own children are still running or queued. Wait for them or stop them first. |
| `lease_held` | Yes | `orchestration_lease(action="acquire")` called while `details.holderPath` holds the write lease. Do read-only work or call `orchestration_wait`. |
| `cannot_stop_self` | No | An agent cannot call `orchestration_stop` on itself. Send `kind="result"` (`outcome="failed"`) to your parent instead. |
| `not_your_descendant` | No | `orchestration_stop` target is not in your descendant subtree. |
| `quiescence_unconfirmed` | No | Worker process group did not confirm exit within the kill grace window; write lease stays fenced until `orchestration_stop` confirms exit. |
| `inbox_backlog` | Yes | You have `> 1000` unread messages. Call `orchestration_status(since=cursor)` before delegating more. |
| `inbox_full`, `rate_limited` | Yes | Message rate or recipient unread cap reached. Wait a few seconds before sending again. |
| `history_truncated` | No | `since` cursor is older than retained history; restart from `details.firstSeq`. |

## Automatic Retries, Stopping, and Crash Cleanup

- **Transient Retries:** Exec automatically retries provider rate limits, 5xx errors, or network blips up to `2` times with backoff, fencing the old attempt so it can never write late. Auth, config, or schema errors (`not_retryable`) fail immediately without retry.
- **Stopping (`orchestration_stop`):** Pass `mode: "interrupt"` to cut a child's current turn while keeping the child session alive for a new `directive`. Pass `mode: "stop"` (default) to terminate the child and its entire descendant subtree.
- **Zero-Byte RSI Worktree Guarantee:** Whether an RSI Swarm ends via `orchestration_lease(action="promote")`, `orchestration_stop`, failure, or a daemon restart (`boot.rs` sweep of `.rsi/*`), Exec terminates all child processes/tabs and removes every temporary child worktree so `0 extra bytes` remain on disk.
