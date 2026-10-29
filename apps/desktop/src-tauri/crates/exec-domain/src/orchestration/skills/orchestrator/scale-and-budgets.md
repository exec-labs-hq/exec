# Scale, Windows, Area Leads, Digests, and Budgets

## What is cheap vs. what is expensive

```text
Queue rows in SQLite (up to 10,000 per run)     =  cheap (bytes on disk)
Running agents in memory (window=8, machine=16) =  expensive (processes, tokens, rate limits)
RSI child worktrees (up to 4 per cohort)        =  < 2ms APFS clonefile, 0 B after promote/prune
```

Exec runs a bounded window of live agents at once and drains the rest from the durable SQLite queue automatically. You never need to manually drip-feed 2 items at a time to avoid overloading the machine.

## Policy Constants and Bounds

All numeric bounds live in `delegation_policy.rs` (checked by `orchestration_catalog` -> `capacity`):

| Bound | Default | Maximum | Notes |
|---|---:|---:|---|
| Tree depth below `/root` (`MAX_DELEGATION_DEPTH`) | `4` | `4` | `/root/a/b/c/d` is the deepest valid path |
| Worktree nesting depth (`MAX_WORKTREE_DEPTH`) | `1` | `1` | Only `/root` (worktree depth 0) may spawn `isolation: "worktree"` |
| Concurrent RSI worktrees per cohort (`MAX_RSI_WORKTREES_PER_COHORT`) | `4` | `4` | Up to 4 simultaneous writers in isolated child worktrees |
| `EXEC_WORKER_PORT_OFFSET` per RSI slot | `+10` | `+40` | Deterministic `+10`, `+20`, `+30`, `+40` port offset |
| Running children per parent (`window`) | `8` | `16` | Configurable per `orchestration_delegate` call (`window: 1..16`) |
| Running agents on this Mac | `16` | `64` | Global machine ceiling (reserves 1 coordinator spot) |
| Waiting/parked agents on this Mac | `64` | `256` | `MAX_PARKED_TOTAL = 256`, `1` parked `orchestration_wait` per session |
| Writers per `worktree_key` | `1` | `1` | 1 writer per shared worktree; 1 writer per RSI child worktree (up to 4 across 4 child worktrees) |
| Items per `orchestration_delegate` call | `1..64` | `64` | Supports 1 single agent or a 64-item swarm batch |
| Run item budget (`runBudgetLeft`) | `100` | `10,000` | Counts logical accepted items once; retries never double-count |
| Task length (`TASK_MAX_CHARS`) | `16384` | `16384` | Characters per item `task` |
| On-the-fly `spec.instructions` | `4000` | `4000` | Characters |
| Message `text` (`MESSAGE_MAX_CHARS`) | `4000` | `4000` | Characters per `orchestration_send` message that is not a result |
| Result `text` (`REPORT_MAX_CHARS`) | `60000` | `60000` | Characters. Over `2000` it is kept whole as a report, and a message carries at most `4000` of it |
| Result `metrics` JSON | `4096` | `4096` | UTF-8 bytes on `kind == "result"` |
| Dependency `INPUTS` attached | `2000` | `8000` | Up to `2000` chars per dependency, `8000` chars total. A longer result says so and names its report |
| Opening prompt launch limit | `32 KiB` | `32 KiB` | `32 KiB` managed, `16 KiB` terminal (`prompt_too_large` if exceeded) |
| Parent write lease expiry | `10 min` | `10 min` | Auto-releases on turn end, mutating child delegation, or 10 min idle |
| Queue item expiration | `24 h` | `24 h` | Unstarted queued items expire after 24 hours |

## Using Area Leads for Large Tasks (`> 12` items)

When a task spans dozens or hundreds of files/packages (e.g., auditing or migrating 80 modules):
- Do not manage 80 leaf workers directly from `/root`.
- Delegate `4` to `8` **Area Leads** (`canDelegate: true`, `isolation: "shared"`), giving each lead a distinct directory slice.
- Each Area Lead fans out its own `read_only` workers, verifies findings, and sends **one synthesized `result`** to `/root`.

```text
/root                             reads lead digests and combines 4-8 lead summaries
  /root/lead_desktop_ui           owns apps/desktop/ui/
    /root/lead_desktop_ui/scan_1  leaf worker
  /root/lead_core_packs           owns packages/core/src/harness-host/packs/
  /root/lead_api_services         owns services/api/internal/
```

## Reading Status Digests and Keyset Paging

To keep your context window clean, `orchestration_status` automatically switches to a **state digest** when you have more than `12` direct children (or more than `50` roster rows):
- Instead of dumping 200 rows into your prompt, `orchestration_status` returns counts per state (`{state, count, sample: [path]}`) plus full rows only for children that need your attention (`asking`, `failed`, `quiet`).
- To page through children of a specific lead and state, call `orchestration_status` with `path: "/root/lead_desktop_ui"`, `state: "done"`, `limit: 50`, and pass the returned `page` cursor on the next call.
- Always check `omitted: { rosterRows, messages }` so you know if rows were summarized.

## Run Budgets and Honest Coverage

- When a call would exceed `runBudgetLeft` (default `100` items), `orchestration_delegate` refuses the whole call with `run_budget_exceeded` and `details.budgetLeft` so partial batches are never stranded.
- Only the person at the Console can raise a run's item budget (up to `10,000`).
- If you hit `run_budget_exceeded`, finish cleanly with the items already accepted and state clearly in your final response how many items were covered and how many remain. Never present partial coverage as 100% completion.
