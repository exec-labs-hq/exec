# Memory QA handoff - 2026-10-01

Paste any linked issue into a coding agent. Each brief is standalone. Preserve the existing dirty worktree; this audit made no source edits. For fixes, prove a regression fails before the change, run affected gates, and use `.agents/skills/isolated-desktop-qa/SKILL.md` for visual verification without taking over the primary display.

## Test context and proven behavior

- Exec ran through `.agents/skills/isolated-desktop-qa/SKILL.md` on virtual display 108, signed in, in the top `t3code` worktree `wt-iuvgv`. Input stayed inside the Exec window.
- Antigravity terminal agent, Gemini 3.8 Flash High: saved project memory `mem_ea2db427-d086-4870-abc6-725251e8a263`; a fresh session retrieved it and correctly separated Markdown quoting `npm run build`, a real `package.json` script edit, and a CSS-only edit. [Write](/private/tmp/exec-memory-qa-agy-conditional-write.jpg) / [retrieval](/private/tmp/exec-memory-qa-agy-conditional-retrieval.jpg).
- Archive, Archived filter, and Restore worked. Both QA memories (`mem_ea2db427-d086-4870-abc6-725251e8a263`, `mem_c16d9fb6-b711-49bb-a982-40a60b03fbef`) are now archived. A third fresh Antigravity session found zero active matches for the archived fixture. [Evidence](/private/tmp/exec-memory-qa-agy-archived-exclusion.jpg).
- Targeted Memory UI run passed: 40 files, 119 tests (`npm --prefix apps/desktop run test:ui -- ui/features/memory ui/features/settings/memory`). This was not a full monorepo gate run.

## Fix briefs

| Priority | Brief |
|---|---|
| P1 blocker | [Pi managed chat fails before a turn](01-pi-managed-startup.md) |
| P1 | [Search shows a false empty state](02-search-empty-state.md) |
| P1 | [Source says Set up after tools work](03-source-tool-status.md) |
| P2 | [Indistinguishable project choices](04-project-picker.md) |
| P2 | [History stale after edit](05-edit-history.md) |
| P2 UX | [Feedback choice disappears](06-feedback-ui.md) |
| P2 quality | [Preview suggestions lack useful rationale](07-preview-suggestions.md) |
| P2 UX | [Trajectory rows lack human-readable labels](08-trajectory-list.md) |
| P3 copy | [Archived and active empty copy is misleading](09-archived-empty-copy.md) |
| P3 visual | [Setup confirmation uses danger styling](10-setup-dialog.md) |

## Coverage limits and extra observations

- Pi managed was selected with Claude Sonnet 5.5, Medium effort, but a memory request and a plain `reply ready` request both failed before output. No Pi injection/retrieval result exists. Do not interpret this as a Memory storage failure.
- Existing Preview candidates were inspected, not approved or dismissed. Source collection/purge settings were inspected, not changed. Trajectory detail opened; exhaustive filter and pagination cases were not run.
- Processing showed `0 in the queue`, `10 of 10 lessons written today`, and Claude Code as the configured writer; this may be valid configuration. Source screens showed six-digit `Previous sessions` counts for Pi and Antigravity; verify count semantics before filing a separate defect.
