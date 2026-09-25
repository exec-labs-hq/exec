use super::catalog::{Skill, SkillFile};
use super::planning_driver::PLANNING_DRIVER;

pub(super) const PLANNING_FILES: &[SkillFile] = &[
    SkillFile {
        path: "SKILL.md",
        contents: PLANNING_SKILL,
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
        path: "planning-driver.py",
        contents: PLANNING_DRIVER,
    },
];

pub fn planning_skill() -> Skill {
    Skill {
        name: "exec-planning",
        files: PLANNING_FILES,
    }
}

const PLANNING_SKILL: &str = r#"---
name: exec-planning
description: Create a concise, evidence-based plan in the current Exec run's durable planning artifacts.
---

# Exec Planning

Use this skill for an implementation plan.

## First, find the artifact boundary

- If `EXEC_PLANNING_DIR` is absent, return a brief chat plan only. Do not create files.
- If `EXEC_PLANNING_DIR` is present, it is the only place for this run's planning documents.
- Run `python3 .agents/skills/exec-planning/planning-driver.py init`, then read `request.md`, `artifact-contract.md`, and the relevant source and tests.
- Do not use `EXEC_RUN_DIR` for planning. It is temporary agent coordination state.

## Write for scanning, not for ceremony

Make `plan.md` the small executable map: outcome, scope, evidence, one compact flow when useful, ordered file-level steps, validation, and material risks.
Use paths and symbols confirmed from source. Label uncertainties rather than inventing details.
Use short tables for three or more mappings. Use ASCII only when it clarifies an ownership boundary, state transition, or sequence.

```text
[request] -> [evidence] -> [ordered changes] -> [proof]
```

Keep the plan brief. Prefer 3-7 ordered steps and one proof per step.

## Add PRDs only when their decision is material

Create a PRD through the driver, then fill it from repository evidence:

```sh
python3 .agents/skills/exec-planning/planning-driver.py create technical-prd
python3 .agents/skills/exec-planning/planning-driver.py create design-prd
```

Create `technical-prd.md` for a material contract, migration, reliability, security, or cross-service decision.
Create `design-prd.md` for a material UI, interaction, responsive, accessibility, or copy decision.
Do not create either merely to make the run look complete.

## Finish

Run `python3 .agents/skills/exec-planning/planning-driver.py validate` before replying.
In chat, give the plan location and a 2-4 bullet summary. Do not implement product changes, start a review, delegate work, or create a second Goal or Run unless the user separately asks.

## Ownership boundaries

The native host owns Goal and Run identity, lifecycle files, and `request.md`.
You own only `plan.md`, and the optional PRDs in `EXEC_PLANNING_DIR`.
Never recreate retired `.exec/plans`, or create comments, AI reviews, revisions, manifests, or plan-board records.
"#;

const ARTIFACT_CONTRACT: &str = r#"# Planning artifact contract

Each Plan-mode conversation has one existing Goal and one existing Run.
The native host provisions this directory before the agent starts:

```text
.exec/goals/<goal-slug>/runs/<run-id>/
├── identity.json          host-owned
├── brief.md               host-owned
├── tasks.md               host-owned
├── state.json             host-owned
├── journal/               host-owned
├── reports/               host-owned
└── planning/
    ├── request.md         host-owned, immutable source request
    ├── plan.md            agent-owned, required
    ├── technical-prd.md   agent-owned, optional
    └── design-prd.md      agent-owned, optional
```

Only write the agent-owned Markdown files shown above.
Do not write elsewhere under `.exec`, including `.exec/runs/`, and do not make a parallel `.exec/plans` or `.exec/planning` tree.

The driver rejects links, unexpected targets, and incomplete plans.
It never publishes or mutates product files.
"#;

const PLAN_TEMPLATE: &str = r#"# Plan: <observable outcome>

## Outcome

- Goal: <what changes and for whom>
- Non-goal: <what remains outside this run>

## Evidence

| Surface | Current behavior | Change driver |
| --- | --- | --- |
| `<path>` | <observed fact> | <why it matters> |

## Flow

```text
[entry] -> [current boundary] -> [changed behavior] -> [observable proof]
```

## Ordered changes

1. `<path>: <symbol>` - <smallest change>. Proof: <test or observable check>.
2. `<path>: <symbol>` - <dependent change>. Proof: <test or observable check>.
3. `<path>: <symbol>` - <regression coverage or cleanup>. Proof: <test or manual QA>.

## Validation

- `<command or scenario>` - <what it proves>.

## Risks / decisions

- <only material risk, compatibility boundary, or unresolved question>
"#;

const TECHNICAL_PRD_TEMPLATE: &str = r#"# Technical PRD: <decision>

## Decision

<One sentence describing the chosen technical boundary.>

## Current evidence

| Path / contract | Current fact | Consequence |
| --- | --- | --- |
| `<path>` | <observed behavior> | <required handling> |

## Proposed flow

```text
[input] -> [validation] -> [owner] -> [durable state] -> [observable result]
```

## Invariants and compatibility

- <must always remain true>
- <migration, rollback, failure, or security behavior>

## Verification

- <targeted automated test and end-to-end evidence>
"#;

const DESIGN_PRD_TEMPLATE: &str = r#"# Design PRD: <experience>

## User outcome

<What a person can now understand or complete.>

## States

| State | Entry | UI behavior | Exit / recovery |
| --- | --- | --- | --- |
| Default | <trigger> | <visible controls> | <next action> |

## Interaction flow

```text
[intent] -> [input] -> [feedback] -> [success or recoverable error]
```

## Responsive and accessibility constraints

- <mobile or narrow-layout rule>
- <keyboard, focus, screen-reader, or motion rule>

## Visual verification

- <specific desktop and mobile scenario>
"#;
