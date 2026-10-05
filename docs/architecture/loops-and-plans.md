# Loops and Plans

Plans, Loops, and Runs are three separate areas with a one-way dependency.
A Plan is memory for an agent session run.
A Loop is an automation that runs until its goal is achieved.
A Run is one agent session of work.

## Target model

```text
PLAN  .exec/plans/EXE-n-slug/        status line is its state, plan_sessions links the chat that wrote it
LOOP  loops table                    name, project, goal, schedule, time limit, plan setting
RUN   runs table                     loop_id is NULL for a chat, previous_run_id chains a pursuit
WORKERS (orchestration)              unchanged
```

## Ownership

| Area | Rust | UI | Disk |
|---|---|---|---|
| Plans | `exec/plan`, `store/plans`, `dispatch/plans` | `features/plans` | `.exec/plans/` |
| Reviews | `exec/review`, `store/reviews`, `dispatch/reviews` | `features/reviews` | `.exec/reviews/` |
| Loops | `loops`, `exec/loops`, `store/loops`, `dispatch/loops` | `features/loops` | `.exec/loops/<slug>/` |
| Runs | `exec/runs`, `store/runs` | `features/orchestration` | `.exec/runs/<run-id>/` |

## Dependency rules

- Plans and reviews import nothing from loops, runs, or orchestration.
- `store/runs` imports nothing from `store/loops`.
- `store/loops` may import `store/runs` and `store/plans`.
- `features/loops` may import the public API of `features/plans`, never its internals.
- The `architecture_boundaries` tests enforce these rules.

## Disk layout

| Tree | Content |
|---|---|
| `.exec/plans/EXE-<n>-<slug>/` | Plan documents, committed |
| `.exec/reviews/<id>.md` | Review reports, committed |
| `.exec/loops/<slug>/pursuits/<pursuit-id>/runs/<nn>-<run-id>/` | One Loop Run record, committed |
| `.exec/runs/<run-id>/record/` | A standalone chat Run record, ignored |
| `.exec/runs/<run-id>/workers/<worker-id>/` | File control, ignored |
