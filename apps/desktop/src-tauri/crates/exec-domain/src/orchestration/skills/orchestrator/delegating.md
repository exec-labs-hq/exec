# Delegating: Spawning 1 Agent or a 64-Agent Swarm

Every delegation uses one MCP tool: `orchestration_delegate`.
Whether you want **1 single agent** (`items: [1 item]`) or a **swarm of agents** (`items: [up to 64 items]`), the tool and rules are identical.

## Step 1: Read `orchestration_catalog` once

Before your first `orchestration_delegate` call in a task, call `orchestration_catalog` with `{}`. It returns:

- `roles`: Built-in and Settings roles, each with `roleId`, `name`, `description`, `mutation` (`"read_only"` or `"mutating"`), and candidate `agents` (`agentId`, `mode`: `"managed"` or `"terminal"`, `tier`: `"tools"` or `"observed"`, `ready: bool`, `reason?`).
- `capacity`: `canStartReadOnly`, `canStartMutating`, `canStartManaged`, `activeInRun`, `queueDepth`, `writeLeaseHolder`, `depthRemaining`, `worktreeDepthRemaining`, `rsiWorktreesFree`, `rsiWorktreesMax`, `windowFree`, `windowSize`, `runBudgetLeft`.
  `canStartManaged` adds the shared session limit to the other capacity checks.
  These flags are advice, not reservations; accepted work can remain queued while capacity is unavailable.
- `adhoc`: `allowed`, `mayCreateWriters`, `rsiSwarmEnabled`, `maxInstructionChars` (`4000`), `childMutationCeiling`, `canDelegate`, and `agents` (with available `models` and `efforts`).

Capacity is live advice, never a lock. If a slot or write lease is busy when you call `orchestration_delegate`, your item is safely `queued`, not dropped.

## Step 2: Choose a Settings `role` or an on-the-fly `spec`

Every item in `items` must supply **exactly one** of `role` or `spec` (supplying both or neither returns `invalid_arguments`):

```text
Does a Settings or built-in role fit?
  |-- Yes --> { "role": "reviewer", ... }          (Respects the person's configured role & model)
  |-- No  --> { "spec": { "label": "...", "instructions": "...", "agent": "codex", "mutation": "read_only" }, ... }
```

- **Built-in and Settings roles (`role`):** `planner` (Planner), `implementer` (Builder), `investigator` (Researcher), `reviewer` (Reviewer), `writer` (Writer), `analyst` (Analyst), `designer` (Designer), and `verifier` (Verifier), plus custom roles from Settings > Orchestration. Choose the job that fits the request, including documents, research, analysis, and design as well as software. Researcher, Reviewer, and Analyst are read-only; the other defaults may create or update files and use OpenCode. Read-only roles use compatible agents because OpenCode cannot enforce read-only access. Always use the catalog's current candidates, including the person's saved preferences.
- **On-the-fly worker (`spec`):** Use when you need a domain specialist (e.g., `"Audio DSP SIMD specialist"`), a specific harness/model (`codex`, `claude_code`, `pi`, `opencode`) for cross-harness diversity in an RSI Swarm, or a sub-orchestrator (`canDelegate: true`).

### `spec` fields and guardrails

```json
{
  "name": "sql_index_pro",
  "isolation": "shared",
  "task": "Check services/api/migrations/ for missing composite indexes on orchestration_workers.",
  "spec": {
    "label": "SQLite & Postgres Index Specialist",
    "summary": "Audits query plans and covering indexes",
    "instructions": "You are a database indexing specialist. Check WHERE and ORDER BY clauses against declared indexes. Return exact CREATE INDEX statements.",
    "agent": "codex",
    "model": "gpt-5-codex",
    "effort": "high",
    "mutation": "read_only",
    "canDelegate": false,
    "fallback": { "agent": "claude_code" }
  }
}
```

- `instructions` (`1..4000` chars): Who the specialist is, what trade-offs to prefer, and what output format to return. Do not repeat `EXEC WORKER BRIEF` protocol rules and never include secrets.
- `agent`: Must name a ready agent from `adhoc.agents` in the catalog.
- `mutation`: Defaults to `"read_only"`. Set `"mutating"` only when the worker must edit files.
- `canDelegate`: Defaults to `false`. Set `true` only for an area lead that must split its own sub-area.
- **Authority ceiling (`exceeds_parent`):** A child can never have more power than its parent. A `read_only` worker cannot spawn a `mutating` worker.

## Step 3: Choose `isolation`: `"shared"` vs. `"worktree"`

| Field | Values | Meaning |
|---|---|---|
| `isolation` | `"shared"` (default) | Shares the parent's worktree. `read_only` workers run in parallel; `mutating` workers take the parent worktree's single write lease one at a time. |
| `isolation` | `"worktree"` | Spawns an isolated APFS Copy-on-Write (`clonefile`) child worktree (up to `4` per RSI cohort, allowed only from `/root` at worktree depth 0). Includes uncommitted parent edits, `.exec/plans/`, `canvases/`, `artifacts/`, `.env*`, and `EXEC_WORKER_PORT_OFFSET`. |
| `baseCommitSha` | Optional Git SHA | Allowed only with `isolation: "worktree"`. Branches the child worktree from an earlier commit lineage instead of `HEAD`. |

## Step 4: Write a self-contained `task` (`<= 16384` chars)

A worker does **not** see your conversation history. Write every `task` so a newly arrived engineer can execute it without guessing:

1. **Goal & Done criteria:** Exact test or benchmark command that proves completion (e.g., `"Done when cargo test -p exec-domain orchestration passes"`).
2. **Owned files & boundaries:** Exact directories/files to edit or inspect, and what not to touch.
3. **Known facts:** Include file paths, type names, or baseline metrics you already discovered so the worker does not waste turns re-searching.
4. **Expected return:** Short summary in `orchestration_send(kind="result")`, `metrics={...}` if quantitative, and an artifact reference for long reports.

## Step 5: Dependencies (`dependsOn`) and Idempotency (`key`)

- `name`: Logical path segment (`[a-z][a-z0-9_]{0,31}`), unique among your children. Defaults to `<role_or_label>_<hash6>`.
- `dependsOn`: Array of sibling `name`s from this call or an earlier call. Exec attaches each dependency's `result` summary (`<= 2000` chars each, `<= 8000` total) into the dependent's opening `INPUTS` block when all dependencies finish with `outcome: "ok"`.
- `key`: Optional replay key (`<= 128` chars). Repeating a call with the same `key` and identical spec returns the original receipt without duplicating workers; a different spec with the same `key` returns `conflict`.
- `window`: Optional integer (`1..16`, default `8`) controlling how many of your children run simultaneously.
