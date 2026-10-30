# Recipes for Multi-Agent Orchestration

Compose these proven patterns using `orchestration_delegate`. Choose `isolation: "shared"` when reading or editing distinct areas of one worktree, and `isolation: "worktree"` when racing competing changes to the same files.

## 1. Pipeline by Default (`isolation: "shared"` + `dependsOn`)

Chain discovery, implementation, and verification in one `orchestration_delegate` call so later steps start automatically without waking you in between:

```text
map_routes (read_only)  -->  impl_handler (mutating)  -->  verify_routes (read_only)
```

Use a full barrier (waiting for all workers before delegating the next stage) only when the next decision genuinely depends on comparing every worker's output first.

## 2. Adversarial Verification (Refutation Triad, `isolation: "shared"`)

When a bug audit or security scan produces candidate findings, false positives waste engineering time.
For high-stakes findings, spawn 3 `read_only` skeptics in parallel, each trying to **refute** the finding from a different angle:
- `skeptic_repro`: Traces the exact call graph and inputs to see if the state is actually reachable.
- `skeptic_types`: Checks invariants, callers, and guards that might already prevent the bug.
- `skeptic_tests`: Checks existing unit/integration tests and runtime constraints.

Keep and fix only findings that survive refutation.

## 3. Multi-Perspective Bug Hunt (`isolation: "shared"` -> `isolation: "worktree"`)

When investigating an elusive production bug or flaky test:
1. **Phase 1 (Shared Read-Only Discovery):** Spawn 3 `read_only` investigators searching orthogonal surfaces in parallel:
   - `git_blame_tracer`: Inspects recent commits touching the failing subsystem.
   - `state_invariants`: Audits lock ordering, async cancellation, and state transitions.
   - `test_log_analyzer`: Inspects failure traces and edge-case inputs.
2. **Phase 2 (Worktree RSI Fix Race):** If Phase 1 surfaces 2 competing root-cause hypotheses on the same module, spawn 2 `isolation: "worktree"` implementers to build and test each fix against the reproduction test in parallel, then `promote` the one that passes cleanly with the smallest diff.

## 4. Multi-Round RSI Evolution (Explore -> Promote -> Exploit)

For deep performance optimization or autoresearch loops (inspired by *RSI-top* and *ShinkaEvolve*):

```text
Round 1 (Wide Exploration, 3-4 worktrees):
  /root/idea_a [p=0.40, codex]       --> p99: 210ns
  /root/idea_b [p=0.35, claude_code] --> p99: 118ns  <-- WINNER (orchestration_lease action="promote")
  /root/idea_c [p=0.25, pi]          --> p99: 195ns

Round 2 (Targeted Exploitation on top of New Parent HEAD, 2-3 worktrees):
  /root/r2_prefetch   [p=0.45, claude_code] (combines idea_b + cache prefetch from idea_a) --> p99: 89ns <-- WINNER
  /root/r2_unroll4    [p=0.35, codex]       (4x loop unroll on idea_b)                     --> p99: 104ns
  /root/r2_alt_branch [p=0.20, pi, baseCommitSha=<Round1_idea_a_sha>] (lineage branch)     --> p99: 130ns
```

Key rules for Multi-Round RSI:
- Promote the Round 1 winner first (`orchestration_lease(action="promote", winnerPath="/root/idea_b")`) so your parent worktree advances to the new baseline and Round 1 worktrees are pruned to `0 bytes`.
- Cross-pollinate: graft the best secondary idea from a Round 1 runner-up into a Round 2 hypothesis.
- If Round 2 stalls on the new `HEAD`, use `baseCommitSha` on one candidate to branch from an earlier promising commit lineage.
- Update your RSI Report Artifact (`swarm-archiver.md`) after each round so the user can see the progression across rounds.

## 5. Hybrid RSI + Sub-Swarm (Worktree Lead with Shared Helpers)

When competing architectural designs are each large enough to benefit from helper agents:
- `/root` spawns 2 `isolation: "worktree"` leads with `canDelegate: true` (`arch_event_sourced` and `arch_state_table`).
- Inside its own isolated child worktree (worktree depth `1`), each lead spawns `isolation: "shared"` read-only mappers and a writer to build and verify its candidate architecture.
- Neither lead can spawn nested worktrees (`MAX_WORKTREE_DEPTH = 1`), keeping disk and process usage bounded.
- Both leads report their final metrics and test outcomes to `/root`, which promotes the winning architecture with `orchestration_lease(action="promote")`.

## 6. UI / Canvas / Artifact Design Race (`isolation: "worktree"`)

Because Exec APFS CoW-clones `canvases/`, `artifacts/`, and `.exec/` into every `isolation: "worktree"` child and assigns `EXEC_WORKER_PORT_OFFSET`:
- Spawn 2-3 `isolation: "worktree"` designers with distinct visual directions (`minimal_dense`, `editorial_cards`, `split_inspector`).
- Each worker edits the component or Canvas/Artifact in its isolated worktree, checks it via `browser_*` (using `EXEC_WORKER_PORT_OFFSET`) or `canvas_screenshot` / `artifact_inspect`, and reports back.
- Promote the winning design with `orchestration_lease(action="promote")`.

## 7. Completeness Critic (`isolation: "shared"`)

Before declaring a complex multi-file task done, spawn 1 `read_only` reviewer (`completeness_critic`) with a single prompt:
`"Check our diff against the original request: what requirement was missed, what test was not run, what edge case is unhandled, and what file violates modularity (<300 lines) or UI token rules?"`
