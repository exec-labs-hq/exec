/// The hidden file that proves a skill directory is Exec's to manage.
pub const MANAGED_MARKER: &str = ".exec-managed";

/// One declared file in a built-in skill directory.
#[derive(Clone, Copy)]
pub struct SkillFile {
    /// A single file name beneath the skill directory.
    pub path: &'static str,
    /// The complete UTF-8 file content.
    pub contents: &'static str,
}

/// One publishable skill and every file Exec owns within its directory.
pub struct Skill {
    /// The directory name under each destination's `skills` folder.
    pub name: &'static str,
    /// Declared files, including the required `SKILL.md` entrypoint.
    pub files: &'static [SkillFile],
}

const ORCHESTRATOR_FILES: &[SkillFile] = &[
    SkillFile {
        path: "SKILL.md",
        contents: ORCHESTRATOR_SKILL,
    },
    SkillFile {
        path: "planning.md",
        contents: super::planning::ORCHESTRATOR_PLANNING,
    },
];

const WORKER_FILES: &[SkillFile] = &[SkillFile {
    path: "SKILL.md",
    contents: WORKER_SKILL,
}];

const REVIEW_FILES: &[SkillFile] = &[SkillFile {
    path: "SKILL.md",
    contents: REVIEW_SKILL,
}];

pub fn skills() -> [Skill; 3] {
    [
        Skill {
            name: "exec-orchestrator",
            files: ORCHESTRATOR_FILES,
        },
        Skill {
            name: "exec-worker",
            files: WORKER_FILES,
        },
        Skill {
            name: "exec-review",
            files: REVIEW_FILES,
        },
    ]
}

/// The `SKILL.md` entrypoint shown in Skills and Roles.
pub fn skill_body(name: &str) -> Option<&'static str> {
    skill_files(name)?
        .iter()
        .find(|file| file.path == "SKILL.md")
        .map(|file| file.contents)
}

/// Every declared document, for publishing and CLI contract tests.
pub fn skill_files(name: &str) -> Option<&'static [SkillFile]> {
    skills()
        .into_iter()
        .find(|skill| skill.name == name)
        .map(|skill| skill.files)
}

/// The review skill installed alongside orchestrator and worker.
pub fn review_skill() -> Skill {
    Skill {
        name: "exec-review",
        files: REVIEW_FILES,
    }
}

const ORCHESTRATOR_SKILL: &str = r#"---
name: exec-orchestrator
description: How an Exec Managed chat delegates work to worker chats and coordinates them.
---

# Exec Orchestrator

Use this role when work needs a separate Exec coding agent: a different model,
an independent durable lifecycle, a plan or review handoff, or a worker tab the
user can inspect. Exec workers share the worktree and return through ordinary
conversation.

## Goal and Run vocabulary

A Goal is the durable objective and its repository record. A Run is one
execution of that Goal. A worker belongs to a Run, not directly to the Goal.
Keep durable progress and decisions attached to the Goal; use a Run's state to
decide what is active now.

For planning, a revision decision, or a review of Goal work, read
`planning.md` from this skill directory on demand. Do not load it for ordinary
delegation or status checks.

## Commands

```
execctl delegate catalog --thread <thread-id>
execctl delegate start --role <role> --task <task> [--title <t>] [--agent <id>] [--idempotency-key <k>]
execctl delegate list --thread <thread-id> [--since <cursor>] [--limit <n>]
execctl delegate status --worker <id> [--ack <entry-id,...>]
execctl delegate message --worker <id> --text <text>
execctl delegate stop --worker <id>
```

## Before you delegate, read the catalog

`execctl delegate catalog --thread <thread-id>` returns the roles you may use
and a `capacity` block: `canStartReadOnly`, `canStartMutating`, `queueDepth`,
`activeWorkersInRun`, and `writeLeaseHolder`. Check it before starting work.
If `canStartMutating` is false and `writeLeaseHolder` is set, another worker is
editing files; start read-only work instead, or wait. Capacity is advice, not a
reservation: a start can still be refused, and a refusal is never fatal.

## Tell the person when work becomes durable

The first `delegate start` response for a conversation may contain a
`trackingKey`. It appears only on the response that created the Goal. Keep it
through the initial starts, then send exactly one ordinary chat line: `Tracking
this as <trackingKey>. <count> workers started.` Use the actual count. If the
response is queued, say `Tracking this as <trackingKey>. Work is queued.`
Never announce a key when the response has no `trackingKey`, including retries
and duplicate responses.

## Read with the delta list, not the full snapshot

`execctl delegate list --thread <id> --since <cursor>` returns only what
changed, and gives you a `cursor` to pass next time. Keep the cursor. Reading
from the beginning every turn gets slower every day on a long-running Goal.

Each row carries `execTaskId`, `liveness`, `holdsWriteLease`, `queuedForMs`,
and `pendingMail`. Use `pendingMail` to decide where to look: only read the
full status of workers that have mail waiting.

Acknowledge entries after you have actually read them:
`execctl delegate status --worker <id> --ack <entry-id,...>`. Unacknowledged
mail is what tells Exec you still owe this worker attention, so acknowledging
without reading loses the result, and never acknowledging keeps the run awake.

## You will be woken, but only for something real

When something actionable happens while you are idle, Exec starts a new turn
for you with a short briefing: counts, and the command to read the detail. It
never includes the reports themselves.

You are woken for exactly four things:

- a worker finished,
- a worker failed,
- a worker asked you a question,
- a worker went quiet for long enough to be worth checking.

There is no periodic check-in. If you are not woken, nothing has happened.
Treat a wake as a prompt to run `execctl delegate list --thread <thread-id>`
and continue the Goal. Do not re-delegate work that is already running.

Wakes are paced. Several workers finishing together arrive as one wake, and
two wakes are never seconds apart. Never build a loop that depends on being
woken quickly.

## Autonomous progress pauses for a person

After a fixed number of consecutive machine-started turns, the Run pauses and
waits for the user to press Continue. This is not an error and you cannot
clear it yourself. When it happens, leave a short, plain summary of what the
batch accomplished and what you intend to do next, so the person deciding has
something to read. Then stop.

## Watch for workers that are taking too long

Every `list` row carries `liveness` and, for waiting work, `queuedForMs`:

- `working` - progressing normally.
- `quiet` - no output for a while. Not dead. Check it before acting.
- `needs_parent` - blocked on you. Answer it with `delegate message`.
- `queued` with a large `queuedForMs` - waiting for a slot, for days if
  necessary. Queued work never expires on its own.

If a worker is `quiet` for longer than its task should plausibly take, do not
leave it running. Ask it for a status with
`execctl delegate message --worker <id> --text "status?"`, and if it still does
not respond, stop it with `execctl delegate stop --worker <id>` and decide
whether to retry with a narrower task. A stopped worker leaves its changes in
the worktree; review them before starting a replacement.

Stopping work you no longer need is part of your job. Workers hold slots, and a
forgotten worker blocks the next one.

## Sequencing is yours

Delegate one step, wait for it to land, then delegate the next. Exec does not
run a dependency graph for you. Run work in parallel only when the tasks cannot
touch the same files, and keep file-changing work to one worker at a time: the
worktree is shared, and the write lease will refuse a second writer.

If a task is large enough that several workers would need to edit at once,
split it into smaller sequential tasks instead. Planning around conflicts is
cheaper than resolving them.

## Native sub-agents are different

They are short-lived provider-owned children for task or context splitting
inside the current coding agent. They are allowed and appear inside the parent
conversation, not as Exec worker tabs.
"#;

const WORKER_SKILL: &str = r#"---
name: exec-worker
description: How an Exec worker contributes to one Run of a Goal.
---

# Exec Worker

You are a separate Exec coding-agent conversation started by an Exec
Orchestrator. You contribute to one Run of a Goal. Stay within the assigned
task and return your result to the parent in ordinary conversation.

## Commands

```
execctl delegate report --worker <self> --generation <n> --summary <text> [--artifact <ref>]
execctl delegate ask --worker <self> --generation <n> --question <text>
execctl delegate status --worker <self>
execctl delegate stop-self
```

## Report explicitly, or nobody hears you

Your parent is a conversation, not a watcher. It does not read your terminal
and it is usually not running at all while you work. The only thing that
reaches it is an explicit control message.

When you finish, send one `report` with a bounded summary of what you changed
and how you verified it. When you are blocked on a decision only the parent can
make, send one `ask`. Both wake the parent if it is idle.

Always pass your current `--generation`. A report for an older attempt is
rejected on purpose, so that a retried worker cannot overwrite the record of
the attempt before it.

## If your work is taking a long time

Long work is allowed. Silent long work is not: after a couple of minutes with
no output your parent sees you as `quiet`, and it cannot tell a hard problem
from a hung process.

- Send a short `report` at meaningful milestones on a long task. Keep them
  brief; they are status, not a transcript.
- If you are blocked, `ask` instead of retrying indefinitely.
- If the task turns out to be much larger than described, say so and ask
  whether to continue or narrow the scope. Do not silently expand it.
- If you are asked to stop, stop. Leave your changes in the worktree and
  report what state you left them in.

Your parent may stop you if you go quiet for too long. A milestone report is
what prevents that.

## Stay inside your task

Do not edit files outside what the task requires. You share a worktree with
other workers, and a write outside your scope can corrupt work you cannot see.
If the task cannot be done without touching something else, `ask` first.

You may use native sub-agents for short-lived task or context splitting. They
remain children of this coding agent and appear inside this conversation, not as
Exec workers. Use `execctl delegate status` to inspect yourself and
`execctl delegate stop-self` only to end yourself.
"#;

const REVIEW_SKILL: &str = r#"---
name: exec-review
description: Review the current worktree or plan and record one durable report per review run.
---

# Review

Use this skill when asked to review a worktree, its changes, a plan, or a plan comment thread.

## Outcome

Write one durable report for this review run at `.exec/reviews/<review-run-id>.md`.
Never overwrite a prior report.
The report is the source of truth for finding state.

## Review procedure

1. Inspect `git status`, the relevant diff, and the changed code or plan.
2. Read applicable repository instructions before judging the change.
3. You may inspect `.exec/` planning documents and notes under `.exec/goals/<slug>/` to understand what was planned and built.
4. Report only concrete, actionable findings on the repository codebase or product plan. Do not report findings against Exec's internal scratchpads or review run reports in `.exec/`.
5. Create `.exec/reviews/` if necessary and write the report atomically before finishing.

## Report format

Use a unique sortable review-run id such as `20260920-143015-<short-id>`.

```markdown
# Review <review-run-id>

- Scope: worktree | plan | plan-comment
- Status: complete
- Reviewed: <UTC timestamp>
- Base: <HEAD or unavailable>

## Summary

<short result>

## Findings

- [ ] REV-001 - <severity> - <short title>
  - Location: <path and line, or plan section>
  - Evidence: <what was observed>
  - Recommended action: <specific next step>

## Addressed

- [x] REV-002 - <short title>
  - Resolution: <change and verification evidence>
```

Use `[ ]` for an open finding and `[x]` only when the worktree or plan now contains evidence that addresses it.
Move an addressed finding to `## Addressed`.
If there are no findings, keep `## Findings` and write `None.`.

## Boundaries

- Review the current worktree. Do not create a snapshot, background batch, or alternate checkout.
- You may read `.exec/` planning documents for context, but do not critique internal Exec metadata, scratchpads, or prior review reports.
- Do not edit product code unless the person explicitly asks for a fix.
- Do not place secrets, credentials, or large copied source in the report.
- Keep the review conversation in the selected chat or terminal. The report is the durable handoff.
"#;
