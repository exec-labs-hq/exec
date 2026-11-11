---
name: fast-test-case-verify
description: MANDATORY for all test and verification work in this repo. Single-file loop while coding, then one parallel agent-verify run before Done. Never run suites one after another.
---

# Skill: Fast Test Case Verify (mandatory)

Don't run all of the test cases all at the same time while checking or testing the feature. Instead, run specific test cases that you actually changed, you have actually created, or the files that you have actually changed. This will actually save a lot of time.

Every test still runs. Only the waiting is removed.
This is the only allowed way to verify. Serial suite runs are forbidden.

## Rules

1. While coding, run only the single test file you touch (section 1). Never loop the full suite. Don't run all of the test cases all at the same time while checking or testing the feature. Instead, run specific test cases that you actually changed, you have actually created, or the files that you have actually changed. This will actually save a lot of time.
2. Before `Done`, run `bash scripts/agents/agent-verify` exactly once, and wait for it. Do not hand-run the underlying commands in sequence.
3. A failure is a bug. Fix the root cause. Never retry to get green, never skip, never turn parallelism off.
4. Never start your own background test or dev processes around it. `agent-verify` owns its processes.
5. Never bypass its lock or delete its temp dirs by hand.

## 1. Inner loop (seconds)

```bash
npm --prefix apps/desktop exec vitest -- run <file>         # desktop UI
(cd packages/core && npx tsx --test <file>)                 # core
(cd services/api && go test ./internal/<pkg>/...)           # Go
(cd apps/desktop/src-tauri && cargo test -p <crate> <name>) # Rust
```

## 2. Before Done (once)

```bash
bash scripts/agents/agent-verify                              # all gates, parallel
bash scripts/agents/agent-verify --only desktop-ui,core-test  # narrow while iterating
bash scripts/agents/agent-verify --only tauri-clippy         # Rust host lint only
bash scripts/agents/agent-verify --with-build                 # + packaging checks (release sidecars, desktop bundle)
```

Gates: line-budget, line-budget-test, memory-reset-test, agent-context, diff-check, core-typecheck, core-lint, core-protocol, core-test, desktop-lint, desktop-typecheck, desktop-ui, studio-lint, studio-typecheck, studio-test, reliability-faults, go, engine-fmt, engine-test, engine-clippy, runtime-diagnostics, voice-integration, voice-recording, voice-tools, qa-window-labels, tauri-fmt, tauri-test, tauri-clippy.
Shared contracts (`exec-protocol`, `migrations/`, IPC types) touch every consumer: run the full set, not `--only`.
The Rust host checks are three independent gates (`tauri-fmt`, `tauri-test`, `tauri-clippy`)
that run concurrently: Cargo holds its target-directory lock only while compiling, so Clippy
compiles while the test binaries execute. `--only tauri-clippy` is a narrow iteration aid
for a change that affects lint alone; it does not replace full verification.
Add new gates to `scripts/agents/agent-verify`. Never add a separate serial path.

## What it guarantees (do not weaken)

| Concern | Behaviour |
|---|---|
| CPU hogging | whole run is `renice`d to 10, other apps keep priority |
| Stampede | machine-wide lock: a second run waits, never doubles the load |
| Hung test | per-run timeout (1800s, `AGENT_VERIFY_TIMEOUT`), then killed and reported |
| Leaked processes | each gate is its own process group, whole tree reaped on exit, Ctrl-C, SIGTERM, SIGHUP, and broken pipe |
| Temp residue | log dir deleted on exit, stale dirs of dead runs reaped, stale lock detected |
| Build output | `desktop-build` writes to the log dir, never `apps/desktop/dist` (Tauri compiles against it) |
| Caches | `target/`, `node_modules/.cache` are kept on purpose (they are what makes reruns fast) |

Do not `kill -9` a run. If one was hard-killed, the next run recovers the lock and reaps its logs.

## Config that makes this fast (keep it)

- `apps/desktop/vitest.config.ts`: `fileParallelism: true`, `pool: 'vmThreads'`. If a test fails only in parallel it shares global state: fix the test.
- `tsc --incremental` in both `typecheck` scripts.
- `apps/desktop` `npm test` already delegates to `agent-verify`.

## Historical timings (11 cores, 18 GB, before full Rust workspace coverage)

| Run | Gates | Wall |
|---|---|---|
| old serial agent-verify | 6 | 155s |
| new `agent-verify` | 15 | 20s, peak ~6 GB |
| new `agent-verify --with-build` | 16 | 41-50s |

The Rust gate now tests and lints every workspace member. These earlier timings
do not represent its expanded coverage; report the actual duration of each run.

## Report

State which gates ran, which passed, and the wall time. Never say `Done` with a gate red or unrun.
