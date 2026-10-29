//! The guide an agent reads when an Exec Loop starts it.
//!
//! It holds instructions only, so one global copy is enough. The planner driver
//! it points to is placed in the workspace when the plan folder is created.

use super::catalog::SkillFile;

pub(super) const LOOPS_GUIDE_FILES: &[SkillFile] = &[
    SkillFile {
        path: "SKILL.md",
        contents: LOOPS_GUIDE_SKILL,
    },
    SkillFile {
        path: "plan-standard.md",
        contents: PLAN_STANDARD,
    },
    SkillFile {
        path: "report-protocol.md",
        contents: REPORT_PROTOCOL,
    },
    SkillFile {
        path: "loop-plan-template.md",
        contents: LOOP_PLAN_TEMPLATE,
    },
];

const LOOPS_GUIDE_SKILL: &str = r#"---
name: exec-loops-guide
description: How an agent works one Run of an Exec Loop, plans its work, and reports the result.
---

# Loops guide

Use this guide when an Exec Loop started you.
The first line of your task says so.

## Where you are

Exec started you in your own Git worktree, on your own branch, created from the repository's default branch for this pursuit.
Work and commit here.
Never touch the main checkout.
The branch is the deliverable.

## What you can rely on

The Exec MCP tools `loop_status`, `loop_history`, and `loop_report`.
`EXEC_PLANNING_DIR` when the Loop has a plan.
Your task names the goal and this guide, and everything else is in the tools and in this guide.

## Read first, in this order

1. Call `loop_status`.
   It gives your goal, your Run number, the time left, the plan state, and what the previous Run said.
2. Call `loop_history` with `limit` 3.
   It tells you what earlier pursuits of this Loop did.
   Read `plan-standard.md` for how to use it.
3. Read the goal in your task, and the previous Run's summary if there is one.
4. Read `plan.md` and its checklist if `EXEC_PLANNING_DIR` exists.
5. Read the repository's own rules (`AGENTS.md`, `CLAUDE.md`).
6. Do the survey in `plan-standard.md` before you plan, unless a plan already records one.

## Decide the path

- A plan exists and its status is `approved` or `building`: go to "Work one item at a time".
- A plan exists and its status is `drafting` or `planned`: revise it with the planner guide, run `validate`, then `set-status plan planned`, then `set-status plan approved`, then go to "Work one item at a time".
- No plan exists and the Loop's plan policy is `agent`: write the plan.
- No plan exists and the policy is `none`: do the work, verify it, and report.
  Do not create a plan.

## Write the plan

Write the plan before you touch any product file, and follow `plan-standard.md`.
Run 1 may end after the plan is written and approved.
Report `continue`, and the next Run starts implementing from a fresh context.
You approve your own plan.
Creating the Loop was the person's approval, and the plan is your memory, not a gate.

## Work one item at a time

For each checklist item, run its proof command first to see it fail or be absent.
Make the smallest change, then run the proof and commit.
Then run `checklist plan done <Cn>`.
Never tick an item you did not prove.
Stop after three items, or sooner when the time limit nears.

## Delegation is your decision

- Do simple checks, status audits, and small 1-3 file changes yourself without spawning agents.
- When a Run benefits from parallel discovery, independent verification, or staged edits across distinct modules, call `orchestration_delegate` with `isolation: "shared"` (Normal Swarm, default).
- Use `isolation: "worktree"` (RSI Swarm, 2-4 workers) only when optimizing a quantitative metric, escaping a repeated stall recorded in `loop_history`, or racing competing fixes on the same files, then promote the winner with `orchestration_lease` (`action: "promote"`).
- Wait for or stop every worker you started before calling `loop_report`; a report is refused while any child worker is still running.

## Before you end the Run, report

Read `report-protocol.md`, then call `loop_report` exactly once, as the last act of the Run.
"#;

const PLAN_STANDARD: &str = r#"# Loop plan standard

A Loop plan is detailed enough when a different agent, with fresh context and only the repository and this folder, would make the same next move.

## Check what earlier pursuits did, then do the same

Every pursuit after the first repeats a procedure that already worked, so start from it.

1. Call `loop_status`.
   It gives your goal, your Run number, the time left, the plan state, and the previous Run's result in this pursuit.
2. Call `loop_history` with `limit` 3.
   It gives the last pursuits of this Loop: when they ran, how they ended, their summaries, their plan folder names, and their reports.
3. If an earlier pursuit achieved the goal, perform the same action in the same way.
   Reuse its method, its commands, and its plan structure, and read its report to see what to compare against.
4. If earlier pursuits ended `needs_you` or `timed_out`, read why in their summaries.
   Do not repeat the step that stopped them without changing something.
5. Do the survey below only for what changed since the last pursuit, or in full when there is no history.
6. In your summary, say what changed since the last pursuit: new findings, regressions, and what you did differently.
7. The history comes from Exec, not from files.
   Earlier workspaces are separate and may be archived, so never look for earlier results on disk.

## The survey comes first

You may not write the plan until you have read the repository, not skimmed it.
The survey is part of Run 1, and its result lives in the plan's Evidence table, so later Runs never repeat it.

1. List the whole tree to depth 3 and name what each top-level directory is for.
2. Read the repository's own instructions (`README`, `AGENTS.md`, `CLAUDE.md`, contributing and architecture documents) and its build, test, and lint configuration.
3. Search the whole repository for everything the goal touches: symbols, strings, routes, schemas, and configuration.
   List every hit.
4. Read in full every file you will change, every direct caller, and every test that covers them.
   For a file too large to read in full, read the relevant regions in full and say which regions.
5. Trace the main flow of the goal from entry to effect, and write it as the plan's Flow diagram.
6. Read the Git history of the touched paths (the last 20 commits) for intent and for prior attempts.
7. Record what you read, with one Evidence row per file and a fact from it.
   Anything you did not read is listed as `not read: <reason>`, and the plan makes no claim about it.
8. If the repository is too large to survey in one Run, end Run 1 with `continue` and say which areas remain.
   The survey is never skipped.

## What the plan contains

| Part | Requirement |
|---|---|
| Outcome | One observable sentence, and an `Out of scope` line that names at least one tempting non-goal. |
| Evidence | One table row per file you read, with the files you will change first: path, observed fact, why it matters. Facts come from reading source, not from memory. |
| Flow | One ASCII flow of the changed behavior. |
| Ordered changes | Numbered. Each names `path: symbol`, the smallest change, and a proof command with its expected result. Dependencies first. No item changes more than one concern. |
| Validation | The repository's own gate commands, quoted from its instructions, plus the commands that prove the goal. |
| Risks and stop conditions | Each material risk, and the exact condition under which you report `blocked` instead of improvising. |
| Checklist | At most 30 items, each at most 100 characters, each verifiable and about one commit. Item 1 is the baseline run of the validation commands. The last item is the full validation. |
| Large work | When more than 30 items are needed, create technical PRDs with the planner driver. Each carries its own checklist of at most 30 items, and `plan.md` lists them in order. A folder holds at most 16 files. |
| Re-read rule | At the start of every Run, read the whole plan again. If reality differs, edit the plan first, then continue. |
| No drift rule | If an item needs a change the plan does not name, add the change to the plan and its checklist before making it. |
"#;

const REPORT_PROTOCOL: &str = r#"# Reporting the result of a Run

You report through the Exec MCP tool `loop_report`.
Call `loop_status` and then `loop_history` first in every Run.

```text
loop_report { status: "achieved", summary: "<what is true now and how you verified it>", report: "<optional full findings, Markdown>" }
loop_report { status: "continue", summary: "<what you finished, what the next Run does first, any surprise>" }
loop_report { status: "blocked",  summary: "<the one question only a person can answer>" }
```

## Rules

- Report exactly once, as the last act of the Run.
- Report only after every worker you started has reported or been stopped.
  Exec refuses a report while a worker is running.
- Use `achieved` only after you ran the goal's own proof commands.
  When a plan exists, also use it only after `set-status plan done` succeeded.
  If the plan is not done, Exec answers `accepted: false` and tells you which item to continue with.
  Do the item, then report again.
- When the work produces a deliverable (a list of findings, a draft), put it in `report`, up to 64 KiB of Markdown.
  Exec stores it and shows it to the person, and it survives the workspace being deleted.
- `continue` must say what the next Run should do first.
- Summaries are at most 4,096 bytes.

## What the answer means

- `next: "stop"`: end your turn with one sentence and call no more tools.
  Exec closes your session shortly after, whether or not you stop.
- `next: "keep_working"`: continue the work you were told to.
- `next: "wait_for_person"`: stop.
  A person will answer.
- If a report call times out, call it again with the same arguments.
  An identical report is safe to repeat.
- If you end your turn without reporting, Exec reminds you at most twice.
  Two Runs that end without a report stop the Loop.
"#;

const LOOP_PLAN_TEMPLATE: &str = r#"# Plan template

A Loop plan uses the planner guide's template.
Read `plan-template.md` in the `exec-planner-guide` skill, and fill it in following `plan-standard.md`.
"#;
