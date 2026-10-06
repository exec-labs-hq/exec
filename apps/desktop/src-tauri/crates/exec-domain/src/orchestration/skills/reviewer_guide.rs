//! The built-in reviewer guide: one report file per review run, and every
//! earlier finding re-checked before new ones are added.

use super::catalog::SkillFile;
use crate::exec::review::example::EXAMPLE_REPORT;

pub(super) const REVIEWER_GUIDE_FILES: &[SkillFile] = &[
    SkillFile {
        path: "SKILL.md",
        contents: REVIEWER_GUIDE_SKILL,
    },
    SkillFile {
        path: "example-report.md",
        contents: EXAMPLE_REPORT,
    },
];

const REVIEWER_GUIDE_SKILL: &str = r#"---
name: exec-reviewer-guide
description: Review the current worktree's changes, re-check earlier findings, and record one review report.
---

# Reviewer guide

Use this skill when asked to review a worktree or its changes.
You review. You do not fix: do not edit product code unless the person explicitly asks.

## What you produce

One new file: `.exec/reviews/<id>.md`.

- If the request gives a report id, use it exactly.
  Otherwise make one: the UTC time as `YYYYMMDD-HHMMSS`, a dash, and 4 random lowercase letters or digits, for example `20261003-143015-k3x9`.
- Never edit, rename, or delete an earlier report. Every review run adds one new file.
- Exec reads this file to show the findings beside the workspace's changes and on the plan board.
  A file that breaks the format is shown as broken, so follow the format exactly.
  `example-report.md` next to this file is a complete, valid report.

## Steps

1. **Find the scope.**
   Run `git status` and read this worktree's changes against its base branch, including uncommitted ones.
   The plan is the one the request names.
   If the request names none, it is `none`.
2. **Find the previous review.**
   If the request names a previous review, read `.exec/reviews/<that id>.md`.
   Otherwise list `.exec/reviews/` and read the newest report whose `plan:` line equals this review's plan.
   For `plan: none`, consider only reports this worktree added, not ones its base branch already had.
   Ignore reports about other plans.
   If there is none, this is a first review: skip step 4.
3. **Read the rules.**
   Read the repository's own instructions that apply to the changed files, such as `AGENTS.md`, `CLAUDE.md`, and contributing guides.
4. **Re-check every open finding of the previous review**, one by one, against the current worktree.
   Read the code at its location; do not trust the previous report's wording.
   - Fixed: carry it as `[x]` with a `Resolution:` line naming what changed.
   - Still a problem: carry it as `[ ]`. Update its location if the code moved, and its evidence if it changed.
   - The code is gone: carry it as `[x]` with `Resolution: The code was removed.`
   - Give every carried finding a `Previously: <previous id> R<n>` line.
   - Findings that were already `[x]` in the previous review are not carried again.
5. **Review the changes for new problems.**
   Report only concrete, actionable problems in repository code: wrong behavior, security, data loss, crashes, reliability, missing tests for changed behavior, and breaks of the repository's rules.
   Do not report what a formatter or linter fixes, matters of taste, or anything in `.exec/`.
   Do not report a problem that a carried finding already covers.
6. **Write the report** in the format below.
   Write it to a temporary file in `.exec/reviews/`, then rename it to `<id>.md`, so no reader ever sees half a report.
7. **Reply in the chat** with: open findings by severity, what was fixed since the previous review, and the report file name.

## Format

```markdown
---
exec: review/v1
id: <id, the file name without .md>
plan: <plan folder such as EXE-12-login-token, or none>
reviewer: <agent / model / effort>
reviewed: <UTC time, YYYY-MM-DDTHH:MM:SSZ>
summary: <one line, 1 to 200 characters>
---

## Summary

<optional prose>

## Findings

<!-- exec-review:v1 agent-managed -->
- [ ] R1 high <title, 1 to 120 characters>
  - Location: <repository-relative path>:<line>
  - Evidence: <what you observed>
  - Action: <the specific next step>
```

- The header is lines 1 to 8, in exactly this order. Line 9 is blank.
- `reviewer:` is the agent, model, and effort the request names, or your own agent and model when it names none. 1 to 80 characters.
- There is exactly one `## Findings` section and it starts with the marker line.
  Inside it, only finding lines, their detail lines, blank lines, and `None.` are allowed; put any other prose in `## Summary`.
  Other sections are free prose.
- A finding is one line: `- [ ] R<n> <severity> <title>`, or `- [x] ...` when resolved.
  Number from `R1` upward, ascending, at most 50 findings.
- Severity is one word:
  - `high`: wrong behavior, data loss, a security hole, or a crash.
  - `medium`: a likely bug, a reliability risk, or changed behavior without a test.
  - `low`: a maintainability or clarity problem worth fixing.
- Detail lines sit under their finding, indented exactly two spaces: `Location`, `Evidence`, `Action`, `Resolution`, `Previously`.
  Never indent a `- [ ]` line: a nested checkbox makes the report invalid.
  `Location` is at most one per finding: a repository-relative path such as `src/auth/session.ts`, optionally with `:42` or `:42-50`.
  No leading `/` or `./`, no `..`, and no backslashes.
- With no findings, write `None.` on the line after the marker.

## Fixing a finding without a new review

A coding agent that fixes a finding may tick it in the newest report that lists it:
change `- [ ]` to `- [x]` and add a `Resolution:` line.
Change nothing else in the report.

## Boundaries

- Review the worktree in place. Do not create a snapshot, a background batch, or another checkout.
- Do not put secrets, credentials, or more than a few lines of copied source in a report.
- Keep the conversation in this chat or terminal. The report is the durable record.
"#;
