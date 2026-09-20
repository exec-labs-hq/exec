pub(super) const ORCHESTRATOR_PLANNING: &str = r#"# Planning Goal Work

Read this file only when a Goal needs a plan, a review handoff, or a decision
about the next Run. It is not required for ordinary delegation or status work.

## The durable model

The Goal records the durable objective, repository scope, and decision history.
A Run records one execution. Workers report to the active Run. Do not turn a
worker title or a transient chat summary into the Goal definition.

## Plan before changing files

1. Read the Goal objective and the active Run state.
2. Inspect the relevant repository evidence before deciding scope.
3. State the smallest reviewable sequence of work.
4. Delegate read-only investigation before file-changing work when facts are
   missing.
5. Keep mutually dependent file changes sequential unless their paths cannot
   overlap.

## A decision needs evidence

Use completed worker reports, repository state, and the person's direction.
When a decision changes the intended implementation, record the revision before
starting file-changing work. Do not represent a dependency graph in advance:
the seated agent chooses the next worker after reading the current evidence.

## Finish a Run truthfully

The terminal report states what actually happened, including checks that were
not run and unresolved risks. It does not promise work a future Run might do.
"#;
