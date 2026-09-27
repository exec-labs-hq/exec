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

const ORCHESTRATOR_FILES: &[SkillFile] = &[SkillFile {
    path: "SKILL.md",
    contents: ORCHESTRATOR_SKILL,
}];

const WORKER_FILES: &[SkillFile] = &[SkillFile {
    path: "SKILL.md",
    contents: WORKER_SKILL,
}];

const REVIEW_FILES: &[SkillFile] = &[SkillFile {
    path: "SKILL.md",
    contents: REVIEW_SKILL,
}];

pub fn skills() -> [Skill; 5] {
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
        Skill {
            name: "exec-planning",
            files: super::planning::PLANNING_FILES,
        },
        Skill {
            name: "exec-computer-use",
            files: super::computer_use::COMPUTER_USE_FILES,
        },
    ]
}

pub fn computer_use_skill() -> Skill {
    super::computer_use::computer_use_skill()
}

/// Files an older Exec published for `skill` and this one no longer declares.
pub(super) fn retired_files(skill: &str) -> &'static [&'static str] {
    match skill {
        "exec-computer-use" => super::computer_use::RETIRED_FILES,
        _ => &[],
    }
}

pub fn planning_skill() -> Skill {
    super::planning::planning_skill()
}

/// The built-in protocol every delegated worker must receive when no
/// organization skill is configured.
///
/// Without this, a worker in personal mode is launched with only its role
/// prose and the task, never the `execctl delegate report` protocol, so it
/// answers in its own chat and never reports back - the parent then waits
/// forever. An orchestrator additionally needs the delegation guidance.
pub fn builtin_protocol_body(role: crate::store::orchestration::WorkerRole) -> &'static str {
    let name = match role {
        crate::store::orchestration::WorkerRole::Orchestrator => "exec-orchestrator",
        crate::store::orchestration::WorkerRole::Worker => "exec-worker",
    };
    skill_body(name).unwrap_or("")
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

/// The built-in reporting protocol installed into a delegated worker's
/// worktree when that worktree is safe for Exec to manage.
pub fn worker_skill() -> Skill {
    Skill {
        name: "exec-worker",
        files: WORKER_FILES,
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

When a task needs a concise implementation plan, use the standalone
`exec-planning` skill. Do not create a persisted product Plan or wait for a
plan-decision record.

## Commands

```
execctl delegate catalog
execctl delegate start --role <role> --task <task> [--title <t>] [--agent <id>] [--idempotency-key <k>]
execctl delegate list [--since <cursor>] [--limit <n>]
execctl delegate status --worker <id> [--ack <entry-id,...>]
execctl delegate message --worker <id> --text <text>
execctl delegate stop --worker <id>
```

These commands are available only when this chat was given an Exec control
path. A sandboxed parent may be unable to run them. If a command is blocked,
do not retry it. Read the durable worker updates supplied in this conversation
and continue only work this chat can complete. Starting or controlling another
worker still requires an unsandboxed parent until a certified tool delivery
path is available.

## Before you delegate, read the catalog

Thread identity is bound to your execution context automatically. Never provide
`--thread`.

`execctl delegate catalog` returns the roles you may use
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

`execctl delegate list --since <cursor>` returns only what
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
for you with a short briefing: counts, and the worker updates themselves,
already included in the turn. You do not need a command to see them. For the
full current picture at any time, read the status files at
`.exec/runs/<run-id>/workers/*/status.json`. They may be repeated after an
interrupted delivery, so do not act twice on the same completed work.

You are woken for exactly four things:

- a worker finished,
- a worker failed,
- a worker asked you a question,
- a worker went quiet for long enough to be worth checking.

There is no periodic check-in. If you are not woken, nothing has happened.
When commands are available, use the delta list to inspect more detail. When
they are blocked, do not retry them. Do not re-delegate work that is already
running.

Wakes are paced. Several workers finishing together arrive as one wake, and
two wakes are never seconds apart. Never build a loop that depends on being
woken quickly.

## After you start work, end your turn

This is a hard rule, not advice.

Once you have started your workers (and, if there is a `trackingKey`, said your
one tracking line), STOP. End the turn. Do not call `delegate list` or
`delegate status` again in the same turn to "check" on work that has had no
time to run. Polling in a loop does nothing but burn turns: a worker that just
started has no result yet, and nudging it with `delegate message` cannot make
it finish. The worker reports through its own channel, and Exec wakes you when
there is something real to see.

The only reasons to act again in the same turn are: a `delegate start` was
refused (handle the refusal), or you still have more distinct workers to start
for this request. Waiting for a result is never one of them.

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
- `needs_parent` - blocked on you. Answer it with `delegate message` when the
  command is available. Otherwise the user must resolve it in Exec Console.
- `failed` - the coding agent stopped on its own (crashed, signed out, hit a
  usage limit). Read its report: Exec hands you the agent's own last words
  verbatim, so the report says why. Decide whether to retry or tell the user.
- `queued` with a large `queuedForMs` - waiting for a slot, for days if
  necessary. Queued work never expires on its own.

If a worker is `quiet` for longer than its task should plausibly take, do not
leave it running. When controls are available, ask it for status and stop it
if it stays silent. When controls are blocked, ask the user to review it in
Exec Console. A stopped worker leaves its changes in the worktree; review
them before starting a replacement.

If a worker is working but on the wrong path, you do not have to wait for it or
throw it away. Redirect it in place:

    execctl delegate message --worker <id> --text <direction> --interrupt

The `--interrupt` flag cuts the worker's current turn before your message lands,
so a looping or misguided worker changes course now instead of finishing the
wrong work first. Without the flag, your message waits until the worker is idle.
Use it to steer, not to micromanage: a worker making real progress needs no
interruption.

When a worker fails, its report carries the coding agent's own error text; do
not rewrite or guess at it - relay what it says when you tell the user.

Stopping or redirecting a worker is part of your job, not a failure of it.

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

## Limits you must respect

These are enforced by Exec. Plan within them instead of fighting them.

- Delegation depth is at most 3. You are level 1; a sub-orchestrator you start
  is level 2; its sub-orchestrator is level 3. A start refused with
  `depth_exceeded` means finish the work with ordinary workers here.
- One file-changing worker at a time per run. The write lease refuses a second
  writer. Read-only work can run in parallel; mutating work is sequential.
- Concurrent active workers per machine are capped (roughly four per CPU core,
  bounded to a floor and ceiling). Over the cap, new work is `queued`, not
  refused, and starts as earlier workers settle. Queuing is normal, not a hang.

## When to delegate vs when to sub-orchestrate

- One bounded piece of work with a clear result -> a worker.
- Several independent read-only investigations -> several workers, then you
  consolidate their reports.
- A whole area that itself needs to be split and coordinated -> one
  sub-orchestrator, given the AREA, which returns a single rolled-up report.

Prefer the smallest structure that fits. Do not start a sub-orchestrator for
work a single worker can finish; the extra level only adds a summary layer.

## Reading live worker status without a command

Your workers' live status is on disk, one small file per worker:

    .exec/runs/<run-id>/workers/<worker-id>/status.json

Read these files any time you want the current picture. They are always
current and never blocked, even when a command would be. Each file has a
`state` and a one-line `headline`. Read them; never write them. Writing into
another node's folder is never correct.

Use the files for the picture, and use `execctl` to act (start, message,
stop). Do not hand-write any file under `.exec/runs/`; that is Exec's to write.

## Splitting a large area into sub-orchestrators

If an area is too large for one set of workers, start a worker whose role is
`orchestrator`. It becomes a sub-orchestrator: it gets its own worktree and may
start its own workers, exactly as you do.

    execctl delegate start --role orchestrator --task <area-task>

Give a sub-orchestrator an AREA, not a single edit. It will split that area
into its own workers and report one summary back to you when the area is done.
You will hear one rolled-up report per sub-orchestrator, not the chatter of its
workers. That is the point: each level summarizes for the level above it.

Delegation has a maximum depth. If a start is refused with `depth_exceeded`,
you are too deep; do the remaining work with ordinary workers instead of
another sub-orchestrator.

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
execctl delegate report --summary <text> [--artifact <ref>]
execctl delegate ask --question <text>
execctl delegate status
execctl delegate stop-self
```

## You own exactly one folder

You have one folder, and it is yours alone:

    .exec/runs/<run-id>/workers/<your-id>/

Write only inside it. Never read from or write into another worker's folder;
you share a worktree, but each worker's folder has exactly one writer, and that
is what keeps many workers safe at once.

You do not write these files by hand. `execctl` writes them for you when you
run its commands. Update your status when you start, at milestones, when you
block, and when you finish.

## Report through execctl, or nobody hears you

Your parent is a conversation, not a watcher. The only thing that reaches it is
an explicit control message, and `execctl` is how you send one.

When you finish, run one `report` with a bounded summary of what you changed
and how you verified it. When you are blocked on a decision only your parent can
make, run one `ask`. Both wake your parent if it is idle. Exec detects your
worker identity and generation from the execution context automatically.

Writing the answer in your chat is NOT reporting. Your chat and your report are
two separate channels: your parent reads the report channel, never your chat.
If you only write a nice final message and never run `report`, your parent sees
nothing, keeps waiting, and the whole Run stalls. Finishing means running
`report`. Do it before you consider the task done.

If an `execctl` command is ever refused because it is blocked in this
environment, do not retry it in a loop. Finish with a clear final answer in
ordinary conversation. Exec captures your final message when you settle, so your
result is never lost even if a command could not be sent.

## If you are a sub-orchestrator

If your task is to OWN an area rather than make one change, you were started
with the orchestrator role and you may start your own workers with
the start command. Split your area into workers, read their status at
`.exec/runs/<run-id>/workers/*/status.json`, and when the area is done send ONE
`report` to your parent that summarizes the whole area. Do not forward your
workers' individual reports upward; summarize them.

The same limits apply to you as to any orchestrator: delegation depth is at
most 3, so if your own `start` is refused with `depth_exceeded` you are the
deepest level and must do the rest with your own hands; only one file-changing
worker runs at a time; and over the machine's concurrency cap new workers
queue rather than fail.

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
- If your parent interrupts you with a new direction mid-task, that direction
  wins. Drop the previous approach and follow it; do not finish the old work
  first.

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
description: Review the current worktree and record one durable report per review run.
---

# Review

Use this skill when asked to review a worktree or its changes.

## Outcome

Write one durable report for this review run at `.exec/reviews/<review-run-id>.md`.
Never overwrite a prior report.
The report is the source of truth for finding state.

## Review procedure

1. Inspect `git status`, the relevant diff, and the changed code.
2. Read applicable repository instructions before judging the change.
3. Report only concrete, actionable findings on the repository codebase. Do not report findings against Exec's internal scratchpads or review run reports in `.exec/`.
4. Create `.exec/reviews/` if necessary and write the report atomically before finishing.

## Report format

Use a unique sortable review-run id such as `20260920-143015-<short-id>`.

```markdown
# Review <review-run-id>

- Scope: worktree
- Status: complete
- Reviewed: <UTC timestamp>
- Base: <HEAD or unavailable>

## Summary

<short result>

## Findings

- [ ] REV-001 - <severity> - <short title>
  - Location: <path and line>
  - Evidence: <what was observed>
  - Recommended action: <specific next step>

## Addressed

- [x] REV-002 - <short title>
  - Resolution: <change and verification evidence>
```

Use `[ ]` for an open finding and `[x]` only when the worktree contains evidence that addresses it.
Move an addressed finding to `## Addressed`.
If there are no findings, keep `## Findings` and write `None.`.

## Boundaries

- Review the current worktree. Do not create a snapshot, background batch, or alternate checkout.
- Do not critique internal Exec metadata, scratchpads, or prior review reports.
- Do not edit product code unless the person explicitly asks for a fix.
- Do not place secrets, credentials, or large copied source in the report.
- Keep the review conversation in the selected chat or terminal. The report is the durable handoff.
"#;
