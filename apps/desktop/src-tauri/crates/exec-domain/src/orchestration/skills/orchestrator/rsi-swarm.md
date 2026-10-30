# RSI Swarm: Competitive Evolution in Isolated Worktrees (`isolation: "worktree"`)

Single-path coding loops suffer from **Exploration Collapse**: when optimizing performance or debugging a subtle failure, a single agent repeatedly tweaks the same narrow idea and plateaus (stalling for 84%-92% of long runs in Stanford's *RSI-top* study).
**RSI Swarm (`isolation: "worktree"`)** solves this by spawning `2` to `4` coding agents in parallel APFS Copy-on-Write (`clonefile`) child worktrees so they can edit and benchmark the **same files simultaneously**, after which you promote the winning implementation and Exec automatically prunes all temporary worktrees (`0 bytes` left behind).

## Exact triggers: when to choose `isolation: "worktree"`

Choose `isolation: "worktree"` when **any** of these three triggers holds:

1. **Quantitative Metric Optimization:** The goal has a measurable objective (p50/p99 latency, throughput req/s, CPU cycles, memory allocation, JS bundle size, Lighthouse score, or benchmark pass rate) where exploring fundamentally different algorithms in parallel beats sequential guessing.
2. **Escaping a Stall / Exploration Collapse:** You (or a Loop Run) tried 1-2 single-path attempts and the test still fails, the benchmark plateaued, or a fix caused a regression elsewhere. Stop repeating small tweaks on the same branch; fan out 2-4 distinct hypotheses in isolated worktrees.
3. **Hard/Flaky Bugs or Competing Architectural/UI Designs on the Same Files:** Two or more plausible root causes or UI/Canvas/Artifact designs require modifying the exact same source files, `.exec/plans/`, `canvases/`, or `artifacts/`, plus running build/test or `browser_*` checks simultaneously.

If tasks touch different files or are read-only, use `isolation: "shared"` (`normal-swarm.md`) instead.

## When NOT to use RSI Swarm (`isolation: "worktree"`)

Do **not** use `isolation: "worktree"` for:
- **Simple questions or small edits:** Answer questions, explain code, or make 1-3 file edits directly yourself with `0` agents.
- **Read-only discovery, audits, or reviews:** Read-only workers never conflict on files; run them in parallel with `isolation: "shared"`.
- **Standard multi-file features across separate modules:** When backend, frontend, and test changes touch distinct files or run in `dependsOn` stages, use Normal Swarm (`isolation: "shared"`). Reserve `isolation: "worktree"` strictly for scenarios that need multiple experimental iterations or competing implementations on the **same files** simultaneously.

## What Exec seeds into each RSI child worktree (`< 2ms`, `0 bytes`)

When `/root` delegates an item with `isolation: "worktree"`, Exec runs `git worktree add --detach` (at `HEAD` or your `baseCommitSha`), applies any uncommitted tracked edits from the parent worktree, and uses macOS APFS Copy-on-Write (`clonefile`) to overlay:
- `.exec/plans/`
- `canvases/` and `.exec/canvases/` (including unsaved drafts)
- `artifacts/` and `.exec/artifacts/` (including unsaved drafts)
- `.env*` files

Each RSI child worktree gets its own independent write lease (`worktree_key = child_worktree_id`), isolated `AgentTabs` browser tabs, and a deterministic `EXEC_WORKER_PORT_OFFSET` (`+10`, `+20`, `+30`, `+40`) in its environment so local dev servers never collide on ports.

## Constructing a high-diversity RSI cohort (2 to 4 workers)

Inspired by Stanford's *RSI-top*, *OpenEvolve*, and *ShinkaEvolve*, an RSI cohort only works if its candidates are **genuinely diverse**. Follow four rules when constructing the `items` array:

### 1. Verbalized Sampling (Explicit Hypotheses + Probabilities)
Never give 3 workers the same generic prompt ("make ring.rs faster") - they will converge on the same obvious edit.
Instead, explicitly sample `2` to `4` orthogonal architectural hypotheses from the solution distribution, including both high-probability mainstream approaches and lower-probability structural bets, and state the verbalized probability `p` in each worker's title and task:
- Candidate 1 (`p=0.40`): Mainstream algorithmic improvement (e.g., batching / caching / pre-allocation).
- Candidate 2 (`p=0.30`): Hardware or data-structure specialization (e.g., lock-free SPSC ring / NEON SIMD vectorization).
- Candidate 3 (`p=0.20`): Radical zero-copy or structural simplification (e.g., arena slice view / zero-allocation state machine).
- Candidate 4 (`p=0.10`, optional): Orthogonal tail hypothesis or hybrid fallback.

### 2. Cross-Harness Diversity
Different coding harnesses (`codex`, `claude_code`, `pi`, `opencode`) have distinct priors and code-generation strengths. Check `orchestration_catalog` -> `adhoc.agents` (or `roles`) and assign different ready harnesses across your RSI candidates when multiple harnesses are `ready: true`.

### 3. Lineage Branching (`baseCommitSha`)
When running multi-round RSI or escaping a local minimum where the latest commit regressed a secondary metric, pass `"baseCommitSha": "<earlier_good_sha>"` on one or more items to branch a candidate from an earlier promising commit lineage while other candidates branch from current `HEAD`.

### 4. Objective Evaluator Contract (`metrics` in `result`)
Every RSI worker task **must** specify the exact verification + benchmark command to run and the exact JSON keys to report in `orchestration_send`:
- Require the worker to pass all correctness tests first (a fast broken implementation is never a winner).
- Require the worker to report structured `metrics` in `orchestration_send(to="parent", kind="result", outcome="ok", metrics={...})`.

## Concrete Example: 3-Way RSI Swarm for Audio Ring Buffer Latency

```json
{
  "items": [
    {
      "name": "idea_lockfree_spsc",
      "title": "[p=0.40] Lock-free SPSC atomic ring with cache-line padding",
      "isolation": "worktree",
      "spec": {
        "label": "Lock-free Rust specialist",
        "agent": "codex",
        "mutation": "mutating",
        "instructions": "You optimize low-latency Rust audio data structures without unsafe UB. Preserve all public signatures in ring.rs."
      },
      "task": "Hypothesis (p=0.40): Replace the Mutex-wrapped ring buffer in packages/engine/execd/src/ring.rs with a cache-line padded single-producer single-consumer atomic index ring (Acquire/Release ordering). Baseline p99 push/pop is 420ns. Run `cargo test -p execd ring` and `cargo test -p execd bench_ring -- --nocapture`. Send kind=result with metrics={\"p50_ns\": <num>, \"p99_ns\": <num>, \"allocs_per_op\": <num>, \"tests_passed\": <bool>}."
    },
    {
      "name": "idea_simd_batch",
      "title": "[p=0.35] Power-of-two mask + contiguous slice batch copy",
      "isolation": "worktree",
      "spec": {
        "label": "SIMD & slice optimization specialist",
        "agent": "claude_code",
        "mutation": "mutating",
        "instructions": "You specialize in contiguous slice copy optimization and branchless ring indexing in Rust."
      },
      "task": "Hypothesis (p=0.35): Round ring capacity to next power of two in packages/engine/execd/src/ring.rs, replace modulo indexing with bitwise mask, and use two contiguous copy_from_slice calls so LLVM auto-vectorizes frame transfers. Baseline p99 is 420ns. Run `cargo test -p execd ring` and `cargo test -p execd bench_ring -- --nocapture`. Send kind=result with metrics={\"p50_ns\": <num>, \"p99_ns\": <num>, \"allocs_per_op\": <num>, \"tests_passed\": <bool>}."
    },
    {
      "name": "idea_uninit_slab",
      "title": "[p=0.25] Pre-zeroed fixed slab with branchless wrap",
      "isolation": "worktree",
      "spec": {
        "label": "Zero-allocation systems engineer",
        "agent": "pi",
        "mutation": "mutating",
        "instructions": "You eliminate heap allocations and branches in real-time audio hot paths."
      },
      "task": "Hypothesis (p=0.25): Eliminate per-read Vec allocation in packages/engine/execd/src/ring.rs by writing directly into caller-provided mutable frame slices with branchless split-range bounds checks. Baseline p99 is 420ns. Run `cargo test -p execd ring` and `cargo test -p execd bench_ring -- --nocapture`. Send kind=result with metrics={\"p50_ns\": <num>, \"p99_ns\": <num>, \"allocs_per_op\": <num>, \"tests_passed\": <bool>}."
    }
  ]
}
```

## Promoting the Winner and Zero-Byte Cleanup

1. Wait for the RSI cohort using `orchestration_wait` (or end your turn). If one candidate clearly wins early and you no longer need a straggler, you may stop the straggler with `orchestration_stop`.
2. Read the results and `metrics` via `orchestration_status`.
3. Verify the winning candidate passed all tests (`outcome: "ok"`) and improved on the baseline metric.
4. Call `orchestration_lease` with `action: "promote"` and `winnerPath`:

```json
{
  "action": "promote",
  "winnerPath": "/root/idea_simd_batch",
  "reason": "Reduced p99 latency from 420ns to 118ns with 0 allocations and all ring tests green"
}
```

What `action: "promote"` does atomically:
- Copies the winning child worktree's tracked and untracked code diff (`src/`, etc.), `canvases/`, `artifacts/`, and `.exec/` version history into your parent worktree.
- Terminates any remaining processes and closes any child `AgentTabs` browser tabs across the cohort.
- Runs `git worktree remove --force` and `git worktree prune` on **all** temporary child worktrees in the cohort (`0 extra bytes` left on disk).

5. **What if every candidate regressed or failed?** Do **not** call `promote`. When all RSI children in the cohort have settled (or been stopped with `orchestration_stop`), Exec automatically prunes their temporary worktrees to `0 bytes` while leaving your parent worktree untouched.
6. **Present the RSI summary:** Write a concise summary in chat and create or update an MCP Artifact comparison report following `swarm-archiver.md`.

## Hard Guardrail: Worktree Nesting Depth = 1

Only `/root` (at worktree depth 0) may delegate items with `isolation: "worktree"`.
If a worker inside an RSI child worktree (`canDelegate: true`) calls `orchestration_delegate` with `isolation: "worktree"`, Exec refuses with `nested_worktree_not_allowed`. That worker *may* delegate helper agents with `isolation: "shared"` inside its own child worktree up to global tree depth `4`.
