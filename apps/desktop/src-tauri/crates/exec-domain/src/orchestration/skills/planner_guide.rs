use super::catalog::{Skill, SkillFile};
use super::planning_driver::PLANNING_DRIVER;
use super::planning_py_commands::PLAN_COMMANDS_PY;
use super::planning_py_grammar::PLAN_GRAMMAR_PY;
use super::planning_py_store::{PLAN_QUALITY_PY, PLAN_STORE_PY};
use crate::exec::plan::templates::{
    DECISION_TEMPLATE, DESIGN_PRD_TEMPLATE, PLAN_TEMPLATE, TECHNICAL_PRD_TEMPLATE,
};

pub(super) const PLANNER_GUIDE_FILES: &[SkillFile] = &[
    SkillFile {
        path: "SKILL.md",
        contents: PLANNER_GUIDE_SKILL,
    },
    SkillFile {
        path: "artifact-contract.md",
        contents: ARTIFACT_CONTRACT,
    },
    SkillFile {
        path: "plan-template.md",
        contents: PLAN_TEMPLATE,
    },
    SkillFile {
        path: "technical-prd-template.md",
        contents: TECHNICAL_PRD_TEMPLATE,
    },
    SkillFile {
        path: "design-prd-template.md",
        contents: DESIGN_PRD_TEMPLATE,
    },
    SkillFile {
        path: "decision-template.md",
        contents: DECISION_TEMPLATE,
    },
    SkillFile {
        path: "planning-driver.py",
        contents: PLANNING_DRIVER,
    },
    SkillFile {
        path: "plan_grammar.py",
        contents: PLAN_GRAMMAR_PY,
    },
    SkillFile {
        path: "plan_store.py",
        contents: PLAN_STORE_PY,
    },
    SkillFile {
        path: "plan_quality.py",
        contents: PLAN_QUALITY_PY,
    },
    SkillFile {
        path: "plan_commands.py",
        contents: PLAN_COMMANDS_PY,
    },
];

pub fn planner_guide() -> Skill {
    Skill {
        name: "exec-planner-guide",
        files: PLANNER_GUIDE_FILES,
    }
}

const PLANNER_GUIDE_SKILL: &str = r#"---
name: exec-planner-guide
description: Create, validate, and advance a plan folder under .exec/plans for the current Exec Plan-mode chat.
---

# Planner guide

Use this skill for an implementation plan.
Plan when the work spans more than one file, a contract, UI, or a migration.

## First, find the plan folder

- If `EXEC_PLANNING_DIR` is absent, return a brief chat plan only. Do not create files.
- If `EXEC_PLANNING_DIR` is present, it is this plan's folder, `.exec/plans/<KEY>-<slug>/`, and the only place for its documents.
  It is committed with the repository.
- Run `python3 .agents/skills/exec-planner-guide/planning-driver.py init`, then read `request.md`, `artifact-contract.md`, and the relevant source and tests.

## Write for scanning, not for ceremony

Make `plan.md` the small executable map: outcome, scope, evidence, one compact flow when useful, ordered file-level steps, validation, and material risks.
Use paths and symbols confirmed from source. Label uncertainties rather than inventing details.
Use short tables for three or more mappings. Use ASCII only when it clarifies an ownership boundary, state transition, or sequence.

```text
[request] -> [evidence] -> [ordered changes] -> [proof]
```

Keep the plan brief. Prefer 3-7 ordered steps and one proof per step.
End feature and bug plans and every PRD with a checklist. Give each item a verifiable outcome. Ideation and decision plans have no checklist.

## Make the plan useful on the board

The Plans board shows one card per plan folder. Write a title that names the work and a summary that states the expected result. Use `feature` for delivery work, `bug` for a known failure, `ideation` for exploration, and `decision` for a choice to record.

| Work | Put in `plan.md` |
|---|---|
| Visual QA | Name the surfaces and states to check, the expected appearance, and where to save or find screenshots outside `.exec/` as inline code paths such as `` `docs/qa/narrow.png` ``. |
| Verification | Name the behavior, test cases, expected results, and evidence that will establish a pass. |
| Work from a template | Fill the provisioned plan for the specific request. Turn relevant steps and acceptance checks into verifiable checklist items. |

Summarize actionable work from existing notes, reports, or templates in the provisioned `plan.md`. Cite local evidence as an inline repository-relative code path outside `.exec/` (for example, `` `docs/qa/narrow.png` ``) rather than a relative Markdown link, or use an HTTPS link. Keep supporting PRDs and decisions in the same plan folder so they open from the card. Work that needs its own card and lifecycle belongs in its own Plan-mode conversation.

## Add documents only when their decision is material

Create each document through the driver, then fill it from repository evidence:

```sh
python3 .agents/skills/exec-planner-guide/planning-driver.py create technical-prd <slug>
python3 .agents/skills/exec-planner-guide/planning-driver.py create design-prd <slug>
python3 .agents/skills/exec-planner-guide/planning-driver.py create decision <slug>
```

Create a technical PRD for a material contract, migration, reliability, security, or cross-service decision.
Create a design PRD for a material UI, interaction, responsive, accessibility, or copy decision.
Create a decision record when two or more viable approaches exist and the choice would be expensive to rediscover.
Do not create any of them merely to make the plan look complete.
A slug is 1 to 40 characters of `a-z`, `0-9`, and `-`.

## Plan state

The `status` line in the `plan.md` header is the only record of plan state.
Never hand-edit the `exec`, `id`, `status`, or `updated` lines, or line 11. Use the driver.
You may edit `title` and `summary` within their limits.
`kind` starts as `feature`. Change it to `bug`, `ideation`, or `decision` only together with the Checklist section: ideation and decision plans have none.

```sh
python3 .agents/skills/exec-planner-guide/planning-driver.py status
python3 .agents/skills/exec-planner-guide/planning-driver.py validate
python3 .agents/skills/exec-planner-guide/planning-driver.py set-status plan <drafting|planned|approved|building|reviewing|done>
python3 .agents/skills/exec-planner-guide/planning-driver.py checklist <plan|file> add "<text>"
python3 .agents/skills/exec-planner-guide/planning-driver.py checklist <plan|file> done <Cn>
python3 .agents/skills/exec-planner-guide/planning-driver.py checklist <plan|file> undo <Cn>
```

`<file>` is `plan` or a file stem such as `technical-prd-01-port-config`.

- After `validate` passes, run `set-status plan planned`, then say exactly: `EXE-<n> is planned. Reply "approved" to start implementation.`
- Run `set-status plan approved` only after the user replies `approved`. Approved plans sit in To do until work starts.
- A human may also approve by editing the `status` line by hand. Before implementing, always run `status`.
  The `status` line is the truth: line 11 may still say "Not approved yet." after a hand edit, and the next driver status change rewrites it.
- Run `set-status plan building` when `plan.md` is approved to start implementation, or when it is in review and feedback requires changes.
- Tick items with `checklist <file> done <Cn>` as each one completes.
- When implementation is ready and review is needed, run `set-status plan reviewing` and summarize the evidence the reviewer should check. Wait for the review outcome before marking the plan done.
- Run `set-status plan done` only when every item is checked, validation passed, and any required review is complete.
- When the plan itself needs revision and fresh approval, run `set-status plan drafting`, revise, validate, and set planned again.

The driver validates every file before `planned` and checks all checklist items before `reviewing` or `done`.

## Finish a planning turn

Run `validate` before replying.
In chat, give the plan location and a 2-4 bullet summary.
Until the plan is approved, do not implement product changes, start a review, start a Loop, or delegate work unless the user separately asks.

## Ownership boundaries

The native host owns the plan folder, `request.md`, and the lifecycle files.
You own `plan.md` and the other plan documents in `EXEC_PLANNING_DIR`.
Write only through the driver or by editing those files. Never write elsewhere under `.exec`,
except to tick a finding you fixed in `.exec/reviews/`, exactly as the `exec-reviewer-guide` skill describes.
Never create comments, AI reviews, revisions, manifests, or database records for a plan.
"#;

const ARTIFACT_CONTRACT: &str = r#"# Plan folder contract

Each Plan-mode conversation has one plan folder.
The native host provisions this committed folder before the agent starts:

```text
<checkout>/.exec/plans/<KEY>-<slug>/
├── plan.md                       required, plan header
├── request.md                    host-owned, no header
├── technical-prd-NN-<slug>.md    optional, doc header, checklist required
├── design-prd-NN-<slug>.md       optional, doc header, checklist required
└── decision-<slug>.md            optional, doc header, no checklist
```

Folder: `EXE-<n>-<slug>`. At most 16 files. Other file names are ignored by Exec and refused by the driver.
Keep the template headings: `validate` checks them and refuses leftover template placeholders.

Plan header, lines 1-9, then a blank line 10 and a note on line 11:

```text
---
exec: plan/v1
id: EXE-42
kind: feature
status: planned
title: Websocket port follows the dev server port
summary: One port source shared by dev server and websocket
updated: 2026-10-02T14:02:00Z
---

> Human approval required. Not approved yet.
```

- `kind`: `feature`, `bug`, `ideation`, `decision`.
- `status`: `drafting`, `planned`, `approved`, `building`, `reviewing`, `done`.
- `title` is 1-80 characters, `summary` is 1-140, `updated` is a UTC time like the example.
- The driver writes line 11: `> Human approval required. Not approved yet.` for drafting and planned, `> Approved by human.` otherwise.

Document headers use `exec: doc/v1`, a `kind` equal to the file prefix (`technical-prd`, `design-prd`, `decision`), and one of `drafting`, `planned`, `building`, or `done`.

Checklist, at the end of the file:

```text
## Checklist

<!-- exec-checklist:v1 agent-managed -->
- [x] C1 Add src/config/port.ts
- [ ] C2 Change dev server to read port.ts
```

- Items are `- [ ] C<n> <text>` or `- [x] C<n> <text>`: ids ascending, 1-30 items, text up to 100 characters, no nesting.
- Required in `plan.md` of kind `feature` or `bug`, and in every PRD. Forbidden in `ideation` and `decision` plans and in decision records.

The driver refuses symbolic links, unexpected targets, and invalid files.
It never publishes or mutates product files.
"#;
