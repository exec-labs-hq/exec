# P2 UX: Trajectory rows show Unknown and raw rollout IDs

**Observed:** The `t3code` Trajectories list showed three sessions with `Unknown` outcome and titles resembling `codex session rollout-<UUID>`. A detail page opened correctly and showed Complete coverage, 17 visible events, and a judgement, but the list gave little human context.

**Expected:** Prefer a task/session summary when available; explain unavailable outcomes plainly. Keep the native ID available as secondary detail for debugging.

**Inspect:** `apps/desktop/ui/features/memory/components/TrajectoryRow.tsx` uses `trajectory.title` and falls back to `Unknown` for other outcome strings. Trace title/outcome production in source import and `TrajectoryListScreen.tsx`.

**Acceptance:** Fixture with raw rollout ID plus usable prompt renders a readable row; genuinely unknown outcomes remain truthful. Verify search and accessible names use the displayed title.
