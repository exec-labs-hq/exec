# Exec Code: Optional Cadence UX — End-to-End ASCII Flows

> Product-flow proposal only. This document does not prescribe implementation architecture.
> It preserves the current Exec Code visual language: compact desktop chrome, repository tree,
> editor tabs, artifact-first work area, right-side files/changes/review panel, and prompt composer.

---

## 1. Product Decision

Cadence should be **optional per work item**, not a mandatory project setup choice.

A user should still be able to import a repository and start coding immediately. When the work
is larger, collaborative, or risky, the same entry point can create a planned task with artifacts,
review gates, and Kanban tracking.

```text
PROJECT = durable repository context
    |
    +-- WORK ITEM = one outcome + one isolated worktree
            |
            +-- Free flow     -> conversation(s) -> changes -> review/PR
            |
            +-- With cadence  -> brief -> artifacts -> approvals -> changes -> review/PR
```

The proposed user-facing term is **Task** for a work item. Today’s thread already owns a durable
worktree, so it is the natural product concept to evolve rather than adding a second parallel
object called “ticket,” “run,” or “workspace.”

```text
CURRENT                                       PROPOSED EVOLUTION

Project                                       Project
  +-- Thread (owns worktree)                     +-- Task (owns worktree)
        +-- Chat tab(s)                                 +-- Mode: Free flow | Cadence
        +-- Files / Changes / Review                    +-- Session tab(s)
                                                        +-- Artifacts (optional)
                                                        +-- Files / Changes / Review
                                                        +-- Board status (if cadence enabled)
```

A free-flow task is not a second-class task. It simply has no planning gates. It can be promoted
to cadence later without losing its conversation, files, or worktree.

---

## 2. What Is Preserved From Today’s Exec Code

```text
+----------------------------------------------------------------------------------+
| [sidebar] [back] [forward]                 project / task          [panel][theme] |
+----------------------+--------------------------------------+--------------------+
| New                  | Workspace tabs                       | Files              |
| Search               | [Chat] [file.ts] [Diff] [+]         | Changes            |
| Workspaces           +--------------------------------------+ Review             |
|                      |                                      | Terminal           |
| REPOSITORIES      [+]|     Current editor / agent work      |                    |
| v vox                |                                      | src/               |
|   task / thread      |                                      | tests/             |
|   task / thread      |                                      |                    |
|                      |                                      |                    |
|                      +--------------------------------------+                    |
| Profile              | Ask Exec...                    [Run] |                    |
+----------------------+--------------------------------------+--------------------+
```

The proposal does **not** replace this with a generic project-management application.

It adds three compact, native surfaces:

```text
1. PROJECT BOARD        Project-level view of planned tasks
2. TASK OVERVIEW        One task’s status, artifacts, activity, and execution
3. ARTIFACT REVIEW      Markdown-first document review with comments and approval
```

The code editor, chat/session tabs, files, changes, review, and terminal remain where they are.

---

## 3. Reference Learnings Applied Selectively

### HumanLayer

Useful ideas:

```text
Task groups sessions + artifacts + worktree
         |
         +-- questions / research / design / structure / plan / implementation
         +-- review comments feed back into agent context
         +-- humans see mistakes before large code changes
```

What Exec should adopt:

- A task is the collaboration and execution boundary.
- Artifacts live beside the work, not in an external document tool.
- Artifact comments become actionable agent context.
- Planning has visible checkpoints, but users choose how much planning they need.
- Users can inspect agent activity without making activity logs the primary UI.

What Exec should **not** copy literally:

- Do not force a six-stage Q/R/D/S/P/I ceremony on every task.
- Do not make users understand agent workflow jargon before starting work.
- Do not add a new full-screen shell that discards Exec’s existing IDE layout.

### Vorflux

Useful ideas:

```text
connect -> input -> plan -> build -> verify -> ship -> repeat
                    ^         ^         ^
                    |         |         +-- proof and review
                    |         +-- parallel execution when justified
                    +-- independent critique catches plan gaps
```

What Exec should adopt:

- The lifecycle should end in verified, mergeable work—not “agent finished.”
- A reviewer can be human, agent, or both.
- Planning and reviewing should use separate context when possible.
- Verification evidence should be attached to the task.

What Exec should **not** make the default:

- Multi-model “plan of plans” for ordinary work.
- Ten parallel sub-agents when one agent is sufficient.
- Automatic shipping without an explicit user or team policy.

---

## 4. Product Principles

```text
+----+ Principle                    Product consequence
| 01 | Fast path stays fast         Import -> prompt -> worktree -> agent remains available
| 02 | Progressive structure        Cadence appears when selected or when free flow is promoted
| 03 | One work identity            Task ties intent, artifacts, sessions, worktree, diff, and PR
| 04 | Artifacts are executable      Approved artifacts become agent context, not dead documents
| 05 | Review before expensive work Gates occur before build and before merge
| 06 | Status is derived             Agent activity updates task status; users do not babysit cards
| 07 | Humans retain authority       Agents draft/revise; named humans approve protected gates
| 08 | The board is a lens           Kanban organizes tasks; it is not a second source of truth
| 09 | Local-first remains clear     Local-only artifacts and shared artifacts are visibly distinct
| 10 | Complexity is earned          Advanced workflows exist, but are never the default ceremony
+----+------------------------------+-------------------------------------------------------------
```

---

## 5. Information Architecture

```text
EXEC
|
+-- Home
|     +-- Start from scratch
|     +-- Clone from GitHub
|     +-- Open local project
|     +-- Recent projects / tasks
|
+-- Project
|     +-- Board                  [new, only shown after first cadence task]
|     +-- All tasks              [free-flow + cadence work history]
|     +-- Project files
|     +-- Project settings
|     |
|     +-- Task
|           +-- Overview
|           +-- Sessions
|           +-- Artifacts
|           |     +-- Brief
|           |     +-- Research       [when needed]
|           |     +-- Design         [when needed]
|           |     +-- Plan
|           |     +-- Verification
|           +-- Files
|           +-- Changes
|           +-- Review
|           +-- Activity
|
+-- Search
+-- Profile / Settings
```

### Scope hierarchy

```text
Project
  |
  +-- Project instructions / repository context
  +-- Cadence default: Ask each time | Free flow | Plan & build
  +-- Board configuration
  +-- Members / reviewers
  |
  +-- Task A [Free flow]
  |     +-- worktree
  |     +-- sessions
  |     +-- changes
  |
  +-- Task B [Plan & build]
  |     +-- brief.md
  |     +-- plan.md
  |     +-- worktree
  |     +-- sessions
  |     +-- verification.md
  |     +-- changes / PR
  |
  +-- Task C [Full design]
        +-- brief.md
        +-- research.md
        +-- design.md
        +-- plan.md
        +-- worktree
        +-- verification.md
        +-- changes / PR
```

---

## 6. Current End-to-End Flow

### 6.1 Current project entry

```text
Launch Exec Code
      |
      v
+-----------------------------+
| Start from scratch          |
| Clone from GitHub           |
| Open Project / Local folder |
+-----------------------------+
      |
      +-------------------+--------------------+
      |                   |                    |
      v                   v                    v
Create project       Clone repository      Pick folder
name + parent        URL + location        register project
+ template                 |                    |
      +--------------------+--------------------+
                           |
                           v
                 Create first thread worktree
                           |
                           v
                 Open workspace in IDE shell
```

### 6.2 Current work loop

```text
Project
  |
  v
Thread / worktree
  |
  +-- open or create chat tab
  |         |
  |         v
  |      prompt agent
  |         |
  |         v
  |      agent reads / edits / runs tools
  |         |
  |         +------> generated files
  |         +------> tool execution rows
  |         +------> task-like output
  |
  +-- inspect Files
  +-- inspect Changes
  +-- inspect Review diff against base
  +-- use Terminal
  |
  v
Continue conversation or remove thread/worktree
```

### 6.3 Current UI map

```text
HOME
+----------------------------------------------------------------------+
| exec                                                                 |
|                                                                      |
| +------------------+ +------------------+ +------------------------+ |
| | Start from       | | Clone from       | | Open Project           | |
| | scratch          | | GitHub           | | Local folder           | |
| +------------------+ +------------------+ +------------------------+ |
|                                                                      |
| Recent projects                                                      |
| project-name                              /local/path                 |
+----------------------------------------------------------------------+

PROJECT WORKSPACE
+--------------------+--------------------------------+----------------+
| Repositories       | Tabs                           | Files          |
| v project          | [Chat] [file] [diff] [+]      | Changes        |
|   thread/worktree  +--------------------------------+ Review         |
|   thread/worktree  | Agent/session/editor           | Terminal       |
|                    |                                |                |
|                    +--------------------------------+                |
|                    | Composer                       |                |
+--------------------+--------------------------------+----------------+
```

### Current gap

```text
Intent in chat
     |
     v
Agent work ---------> files + tool events + diff

Missing durable connective tissue:

intent --X--> agreed scope --X--> reviewed plan --X--> ownership/status
       --X--> artifact comments --X--> approval history --X--> completion proof
```

---

## 7. Proposed Entry Flow: Preserve Import, Decide Cadence at Work Start

Project import should remain infrastructure setup—not a planning wizard.

```text
Launch Exec Code
      |
      v
[Start from scratch] [Clone GitHub] [Open local folder]
      |
      v
Project ready
      |
      v
+------------------------------------------------------------------------+
| What do you want to build?                                             |
|                                                                        |
| Describe the outcome...                                                |
|                                                                        |
| [Project: vox]  [Approach: Free flow v]                         [Run]  |
+------------------------------------------------------------------------+
                          |
              +-----------+----------------+
              |                            |
              v                            v
         FREE FLOW                    WITH CADENCE
         start now                    create task
              |                            |
              v                            v
       worktree + session           brief + workflow preview
```

### Why cadence is selected here

```text
PROJECT IMPORT asks:  “Where is the code?”
TASK START asks:      “How should this work be governed?”
```

Mixing those decisions would burden users who only want to open a repository, inspect code, or
fix something quickly.

---

## 8. Updated Home Screen

The current three project cards and recent list remain. The only meaningful change is that recent
rows can show whether the latest work is free flow or cadence-managed.

```text
+--------------------------------------------------------------------------------+
| exec                                                               [profile]  |
|                                                                                |
| +------------------+ +------------------+ +----------------------------------+ |
| | Start from       | | Clone from       | | Open Project                     | |
| | scratch          | | GitHub           | | Local folder                     | |
| +------------------+ +------------------+ +----------------------------------+ |
|                                                                                |
| Recent projects                                                               |
| ------------------------------------------------------------------------------ |
| vox                    3 in progress · 1 review          /Users/me/code/vox    |
| payments-api           Last opened 2h ago                /Users/me/payments    |
+--------------------------------------------------------------------------------+
```

No global Kanban is placed on Home in v1. Cadence is meaningful in repository context; a global
portfolio board can come later only if users need cross-project triage.

---

## 9. New Task Flow

### 9.1 Composer-first creation

```text
User enters:
“Add resumable uploads and preserve progress after app restart.”

                          |
                          v
+--------------------------------------------------------------------------------+
| Project: desktop                                                               |
|                                                                                |
| Add resumable uploads and preserve progress after app restart.                 |
|                                                                                |
| [Attach] [Model] [Approach: Ask each time v]                            [Run]  |
+--------------------------------------------------------------------------------+
                          |
                          v
+-------------------------------- Choose approach -------------------------------+
|                                                                                |
|  Free flow                                                                     |
|  Start coding now. No planning gates.                              [Start]      |
|                                                                                |
|  Plan & build                                      RECOMMENDED                 |
|  Draft a brief and implementation plan, then wait for approval.    [Choose]     |
|                                                                                |
|  Full design                                                                   |
|  Research, design, plan, implement, and verify with review gates.  [Choose]     |
|                                                                                |
|  Project default: Ask each time                                  [Remember]     |
+--------------------------------------------------------------------------------+
```

Do not ask every time when a project default is configured. The approach remains editable before
the first gated phase begins.

### 9.2 Lightweight recommendation

The system may recommend—not force—a cadence based on observable risk.

```text
Small, clear, reversible request
      -> Free flow suggestion

Cross-cutting change / migration / auth / payments / vague scope / many files
      -> Plan & build suggestion

New product surface / major architecture / unclear user flow / high-risk migration
      -> Full design suggestion
```

Recommended copy:

```text
“This may touch persistence and recovery behavior. Plan & build can surface edge cases before
implementation. You can still start free flow.”
```

Never use fear copy such as “Free flow is unsafe.”

---

## 10. Cadence Templates

Keep v1 to three understandable choices.

```text
+----------------+---------------------------------------------------------------+
| FREE FLOW      | Start -> Build -> Verify -> Review/PR                         |
|                | No artifact approval required                                 |
+----------------+---------------------------------------------------------------+
| PLAN & BUILD   | Brief -> Plan [approval] -> Build -> Verify -> Review -> Done |
|                | Default structured workflow                                   |
+----------------+---------------------------------------------------------------+
| FULL DESIGN    | Brief -> Research -> Design [approval] -> Plan [approval]      |
|                |       -> Build -> Verify -> Review -> Done                    |
+----------------+---------------------------------------------------------------+
```

Advanced teams may later save custom templates, but v1 should not ship a workflow builder.

### Adaptive phases

```text
A phase may be omitted only when its output is unnecessary and the omission is visible.

Example:
Research: Skipped — existing repository pattern is clear
Design:   Skipped — no user flow or architecture decision changes

NOT:
Agent silently jumps from vague request to implementation.
```

---

## 11. Project Workspace After Cadence Is Introduced

The existing repository tree stays. Add a compact project-level Board row and show task status on
worktree rows.

```text
+----------------------+---------------------------------------+-------------------+
| New                  | vox / Board                           | Filters           |
| Search               +---------------------------------------+-------------------+
| Workspaces           |                                       | Assignee          |
|                      | BACKLOG  PLANNING  IN PROGRESS REVIEW | Labels            |
| REPOSITORIES      [+]|                                       |                   |
| v vox                | [task]   [task]    [task]      [task] |                   |
|   Board          (3) | [task]             [task]             |                   |
|   All tasks          |                                       |                   |
|   ─────────────────  |                                       |                   |
|   ◐ resumable upload |                                       |                   |
|   ○ fix tooltip      |                                       |                   |
|   ● auth refresh     |                                       |                   |
|                      |                                       |                   |
| Profile              |                                       |                   |
+----------------------+---------------------------------------+-------------------+
```

When a project has never used cadence:

```text
Sidebar does not show an empty “Board” section permanently.

First cadence task created
          |
          v
“Board” and “All tasks” appear for that project
```

This keeps free-flow-only users close to today’s UI.

---

## 12. Kanban Board

### 12.1 Board columns

Use five durable columns. “Blocked” is a status token, not a sixth parking-lot column.

```text
+------------------+------------------+------------------+------------------+------------------+
| BACKLOG       4  | PLANNING      2  | IN PROGRESS   3  | REVIEW        1  | DONE          8  |
+------------------+------------------+------------------+------------------+------------------+
| Upload retries   | Resumable upload | OAuth refresh    | Rate limiter     | Search index     |
| Free flow        | Plan awaiting    | Build · 3/6      | Human review     | Merged #482      |
|                  | A Maajith        | Agent running    | 2 comments       |                  |
|                  |                  |                  |                  |                  |
| CLI colors       | Billing export   | [BLOCKED]        |                  |                  |
| Full design      | Design draft     | Needs secret     |                  |                  |
+------------------+------------------+------------------+------------------+------------------+
```

### 12.2 Status derivation

```text
EVENT                                              BOARD RESULT
Task captured, not started                         Backlog
Agent drafting brief/research/design/plan           Planning
Artifact awaiting approval                          Planning + “Approval needed”
Approved plan, build not started                    Planning + “Ready to build”
Agent/user starts implementation                    In Progress
Agent requires unavailable input/dependency         In Progress + BLOCKED
Verification complete and review requested          Review
Changes requested                                   In Progress or Review, based on active work
PR merged / task manually accepted                  Done
Task cancelled                                      Archived, not Done
```

Drag-and-drop is supported, but it should invoke the underlying action rather than merely repaint
a status.

```text
Drag “Planning” -> “In Progress”
             |
             v
Plan approved? ---- no ----> “Approve plan before building”
      |
     yes
      |
      v
Start implementation / assign executor
```

### 12.3 Card anatomy

```text
+--------------------------------+
| Resumable uploads              |  outcome, not branch name
| Plan awaiting approval         |  current phase / next action
| ● A Maajith       2 comments   |  owner + unresolved review
| updated 4m ago                 |  freshness
+--------------------------------+
```

Cards should not show tokens, model names, branch hashes, every artifact, or agent logs by default.
Those belong in task detail.

---

## 13. Task Overview

Opening a board card or task row opens a task workspace inside the existing center editor.

```text
+----------------------+------------------------------------------+------------------+
| REPOSITORIES         | resumable uploads              [Share]  | TASK             |
| v desktop            | [Overview][Session][Artifacts][Changes] | Status Planning  |
|   Board              +------------------------------------------+ Owner  A Maajith |
|   All tasks          |                                          | Reviewer Sarah   |
| > ◐ resumable upload | Resumable uploads                        | Cadence Plan+Build|
|   ○ tooltip fix      | Preserve progress after app restart.     |                  |
|                      |                                          | Worktree         |
|                      | NEXT ACTION                               | Create after plan|
|                      | Plan is ready for your review.            |                  |
|                      | [Review plan] [Ask Exec to revise]        | Links            |
|                      |                                          | Linear ENG-123   |
|                      | ARTIFACTS                                 | PR —             |
|                      | ✓ brief.md                                |                  |
|                      | ◐ plan.md · 2 unresolved comments         |                  |
|                      | ○ verification.md                         |                  |
|                      |                                          |                  |
|                      | ACTIVITY                                  |                  |
|                      | Exec updated plan.md · 4m                 |                  |
+----------------------+------------------------------------------+------------------+
```

The page prioritizes **next action**, not a firehose of agent events.

```text
Possible next actions:
- Answer 3 clarifying questions
- Review design
- Approve plan
- Resolve 2 comments
- Provide missing environment secret
- Review changes
- Merge PR
```

---

## 14. Planning and Artifact Generation Flow

### 14.1 Brief first

```text
Task created with cadence
        |
        v
Exec inspects task text + project instructions + repository
        |
        v
Can scope be stated confidently?
        |
   +----+----+
   |         |
  yes        no
   |         |
   |         v
   |    Clarifying questions
   |    +--------------------------------------------+
   |    | 1. Should partial uploads survive logout? |
   |    | 2. Is backward migration required?        |
   |    | 3. Which platforms are in scope?          |
   |    +--------------------------------------------+
   |         |
   |         v
   |    Human answers in one response
   |         |
   +---------+
        |
        v
Draft brief.md
        |
        v
Continue automatically to selected workflow
```

### 14.2 Artifact sequence

```text
PLAN & BUILD

brief.md
   |
   v
plan.md -----> human/agent review comments
   ^                    |
   |                    v
   +------------- revise until resolved
                        |
                        v
                    [Approve]
                        |
                        v
                  implementation

FULL DESIGN

brief.md -> research.md -> design.md -> [Design approval]
                                      -> plan.md -> [Plan approval]
                                                  -> implementation
```

### 14.3 Artifact definitions

```text
brief.md
  - problem / desired outcome
  - users and use cases
  - in scope / out of scope
  - constraints
  - acceptance criteria
  - unresolved questions

research.md                         [only when needed]
  - relevant repository patterns
  - dependencies and external facts
  - evidence with file/link references
  - risks and unknowns

design.md                           [only when behavior/architecture warrants]
  - current state
  - proposed user/system flow
  - alternatives considered
  - key decisions and trade-offs
  - failure / empty / loading states
  - rollout implications

plan.md
  - ordered, reviewable phases
  - files/modules expected to change
  - tests and verification for each phase
  - dependencies
  - acceptance-criteria mapping
  - explicit non-goals

verification.md
  - checks run and results
  - screenshots/video/log evidence where relevant
  - acceptance-criteria results
  - known limitations
```

Artifacts should have friendly labels in navigation while retaining recognizable Markdown names.

```text
UI LABEL          FILE / ARTIFACT NAME
Brief             brief.md
Research          research.md
Design            design.md
Implementation    plan.md
Verification      verification.md
```

---

## 15. Artifact Review UI

### 15.1 Review surface

```text
+----------------------+------------------------------------------------+----------------------+
| ARTIFACTS            | plan.md                               v3       | COMMENTS             |
|                      |                                                |                      |
| ✓ Brief              | # Implementation plan                          | Sarah · line 18      |
| ✓ Research           |                                                | Does this also need  |
| ◐ Plan           (2) | ## Phase 1 — persistence schema                | a rollback path?     |
| ○ Verification       |                                                | [Reply] [Resolve]    |
|                      | Add upload checkpoint records...                |                      |
|                      | ---------------- selection ------------------   | Exec · proposed     |
|                      | Migration runs on first launch.                 | I can add a versioned|
|                      | ---------------------------------------------   | rollback section.   |
|                      |                                                | [Apply revision]     |
|                      | ## Phase 2 — resume coordinator                 |                      |
|                      | ...                                            |                      |
|                      |                                                |                      |
|                      +------------------------------------------------+                      |
|                      | [Comment] [Ask Exec]       [Request changes] [Approve plan]          |
+----------------------+------------------------------------------------------------------------+
```

### 15.2 Comment-driven revision

```text
Reviewer selects text
        |
        v
Writes comment
        |
        +--> ordinary discussion
        |
        +--> “Ask Exec to address”
                    |
                    v
          Agent receives:
          - selected text
          - comment thread
          - current artifact version
          - task brief + relevant repository context
                    |
                    v
          Proposed revision shown as artifact diff
                    |
             +------+------+
             |             |
             v             v
          Apply          Reject / edit
             |
             v
      New artifact version; comment may be resolved
```

The agent must not silently rewrite an artifact that is actively under review.

### 15.3 Approval rules

```text
[Approve plan]
      |
      v
Any unresolved blocking comments? ---- yes ----> show blockers; remain Planning
      |
      no
      |
      v
Record approver + version + timestamp
      |
      v
Task becomes “Ready to build”
      |
      +--> Start now
      +--> Assign to agent
      +--> Schedule / leave ready
```

If an approved artifact changes materially:

```text
Approved plan v3 -> material edit -> approval becomes “Stale”
                                      |
                                      v
                                re-approval required
```

Typo-only edits can retain approval if the diff is explicitly classified as non-material and is
visible in history.

---

## 16. Worktree Timing

Do not always create the worktree at cadence-task creation. Planning can inspect the base repository
read-only; implementation isolation is needed when code changes begin.

```text
FREE FLOW
Task starts -> create worktree immediately -> start session

WITH CADENCE (default)
Task starts -> draft/review artifacts -> plan approved -> create worktree -> start build

WITH CADENCE (user asks for exploratory code)
Task starts -> create worktree early -> label “Exploration” -> no merge until plan approval
```

This avoids a large population of abandoned planning worktrees while preserving isolation when an
agent needs to experiment.

Task detail always makes the state explicit:

```text
Worktree
○ Not created — will be created when implementation starts

or

Worktree
● vox/task/resumable-uploads
  /Users/me/.exec/worktrees/vox/resumable-uploads
```

---

## 17. Implementation Flow

```text
Plan approved
      |
      v
Choose executor
+-------------------------------+
| Exec agent                    |
| Me                            |
| Teammate                      |
+-------------------------------+
      |
      v
Create / reuse task worktree
      |
      v
Open existing Exec workspace shell
      |
      +-- Overview tab remains available
      +-- Session tab opens agent conversation
      +-- Artifact tabs remain pinned/readable
      +-- Files / Changes / Review stay in right panel
      +-- Terminal stays available
      |
      v
Agent implements plan phase 1
      |
      +--> tool and file activity streams to task activity
      +--> checklist progress updates plan phase
      +--> board derives “In Progress”
      |
      v
Phase verification
      |
      +-- fail -> agent fixes or marks blocked
      +-- pass -> next phase
      |
      v
All phases complete
      |
      v
Generate verification.md + request review
```

### Implementation workspace

```text
+----------------------+-------------------------------------------+-------------------+
| v desktop            | [Session][plan.md][upload.ts][Diff] [+]  | Files             |
|   Board              +-------------------------------------------+ Changes           |
|   All tasks          | PHASE 2 OF 4 · Resume coordinator        | Review            |
| > ● resumable upload | [✓ Schema] [● Coordinator] [○ UI] [○ QA] | Terminal          |
|                      +-------------------------------------------+                   |
|                      |                                           | M upload.ts       |
|                      | Agent/session or active file editor       | A checkpoint.ts   |
|                      |                                           | M upload.test.ts  |
|                      |                                           |                   |
|                      +-------------------------------------------+                   |
|                      | Ask Exec...                        [Run]  |                   |
+----------------------+-------------------------------------------+-------------------+
```

The phase strip is compact and optional. It should not reduce the editor into a dashboard.

---

## 18. Plan Drift During Implementation

Real work changes the plan. The UI should distinguish harmless execution detail from scope change.

```text
Agent discovers new information
          |
          v
Does it change scope, architecture, acceptance criteria, or risk?
          |
     +----+----+
     |         |
    no        yes
     |         |
     v         v
Log note    Pause affected phase
Continue        |
                v
        Proposed plan amendment
                |
                v
        Reviewer sees artifact diff
                |
          +-----+------+
          |            |
       Approve       Reject / redirect
          |
          v
       Resume build
```

Copy:

```text
“Plan change requires review: checkpoint encryption affects the persistence schema and migration.”
```

Avoid restarting the entire workflow for a small file-path or test-command adjustment.

---

## 19. Blocking and Human Handoffs

```text
Agent cannot continue
      |
      v
Classify blocker
+-------------------------------+
| Decision needed               |
| Missing access / secret       |
| External dependency           |
| Test or environment failure   |
| Reviewer response needed      |
+-------------------------------+
      |
      v
Task remains in current column + BLOCKED token
      |
      +--> named owner notified
      +--> next action placed at top of Task Overview
      +--> agent may continue independent phases
      |
      v
Human resolves / answers
      |
      v
Agent resumes from checkpoint
```

Do not move blocked items back to Backlog; that hides active work and loses accountability.

---

## 20. Code Review and Verification

### 20.1 Review request

```text
Implementation phases complete
        |
        v
Exec runs required checks
        |
   +----+----+
   |         |
 pass       fail
   |         |
   |         v
   |    Fix within scope?
   |      | yes -> repair -> rerun
   |      | no  -> BLOCKED / request decision
   |
   v
verification.md updated
        |
        v
Task -> Review
        |
        +--> Human code review
        +--> Independent agent review [optional/project policy]
```

### 20.2 Unified review surface

The existing Changes/Review panel remains the code-review surface. Cadence adds traceability above
the diff rather than creating another diff viewer.

```text
+------------------------------------------+-------------------------------+
| REVIEW · resumable uploads               | FILES CHANGED  8             |
| Plan v3 · approved by Sarah              |                               |
| Verification 18/18 passed                | M src/upload.ts               |
| Acceptance criteria 5/5 met              | A src/checkpoint.ts           |
| 2 agent findings · 1 unresolved          | M test/upload.test.ts         |
+------------------------------------------+-------------------------------+
| diff --git a/src/upload.ts ...                                            |
|                                                                          |
| + async function resumeUpload(...) {                                     |
| +   ...                                                                  |
|                                                                          |
| [Comment] [Ask Exec to fix] [Request changes] [Approve changes]           |
+--------------------------------------------------------------------------+
```

### 20.3 Separate review context

```text
Builder agent context                    Reviewer agent context
- approved artifacts                    - approved artifacts
- implementation session                - final diff
- tool history                           - verification evidence
                                        - repository standards
                                        - no builder’s hidden reasoning

               both produce findings on the same Task
```

This is more valuable than using many agents during every phase. It provides independent scrutiny
at the two expensive boundaries: plan approval and code approval.

---

## 21. PR and Completion Flow

```text
Review approved
      |
      v
+----------------------------------+
| Create pull request              |
| Push branch                      |
| Keep local only                  |
+----------------------------------+
      |
      v
PR created
      |
      +--> task links PR
      +--> artifact summary included in description
      +--> acceptance criteria included
      +--> verification evidence included
      |
      v
CI status syncs
   +-- failing -> Review + BLOCKED/Needs fix
   +-- passing -> Ready to merge
      |
      v
Explicit merge action or repository auto-merge policy
      |
      v
Done
      |
      +--> preserve artifacts and review history
      +--> preserve task/PR linkage
      +--> offer worktree cleanup
      +--> summarize reusable project learning
```

### Completion screen

```text
+--------------------------------------------------------------------+
| ✓ Resumable uploads shipped                                        |
|                                                                    |
| PR #482 merged into main                                           |
| 8 files changed · 18 checks passed · 5 criteria met                |
|                                                                    |
| Artifacts                                                          |
| brief.md · plan.md v3 · verification.md                            |
|                                                                    |
| [View PR] [Open final diff] [Clean up worktree] [Start follow-up]   |
+--------------------------------------------------------------------+
```

“Agent completed” does not equal “Done.” Done is tied to the team’s completion policy:

```text
Local project:   human accepts changes
GitHub project:  PR merged
Custom policy:   configured terminal state, visible in project settings
```

---

## 22. Free-Flow End-to-End Flow

This remains the shortest path.

```text
Open/import project
      |
      v
Enter prompt
      |
      v
Approach: Free flow
      |
      v
Create task + worktree + session
      |
      v
Agent works in existing IDE workspace
      |
      +--> user converses
      +--> user edits directly
      +--> files / changes / terminal remain available
      |
      v
Verify
      |
      v
Review diff
      |
      +--> accept local changes
      +--> create PR
      +--> continue working
```

Minimal UI:

```text
+----------------------+--------------------------------------+--------------------+
| v project            | [Session][file.ts][Diff]            | Files              |
| > ● tooltip fix      +--------------------------------------+ Changes            |
|                      | Agent/session/editor                 | Review             |
|                      |                                      | Terminal           |
|                      +--------------------------------------+                    |
|                      | Ask Exec...                    [Run] |                    |
+----------------------+--------------------------------------+--------------------+
```

No empty Brief, Design, Plan, or Board ceremony is inserted into this flow.

---

## 23. Promote Free Flow to Cadence

A user often discovers complexity after starting. Promotion must be safe and lossless.

```text
Free-flow task in progress
        |
        v
Task menu -> “Add planning cadence”
        |
        v
+-----------------------------------------------------------+
| Exec will summarize the current intent, decisions, and    |
| changes into a brief. Existing work remains untouched.    |
|                                                           |
| [Plan & build] [Full design] [Cancel]                      |
+-----------------------------------------------------------+
        |
        v
Pause new agent edits
        |
        v
Generate brief from conversation + current diff
        |
        v
Mark existing code as “Pre-plan changes”
        |
        v
Draft remaining artifacts
        |
        v
Review / approve
        |
        v
Resume in same worktree and task
```

The user should not need to move chats, copy files, recreate a worktree, or create a duplicate card.

---

## 24. Remove or Simplify Cadence

Users also need an escape hatch.

```text
Cadence task before implementation
      |
      v
Task menu -> Change approach
      |
      +--> Plan & build -> Free flow
      |       keeps existing artifacts as reference
      |       removes future approval gates
      |
      +--> Full design -> Plan & build
              keeps research/design
              skips remaining design gate if explicitly confirmed
```

After protected implementation begins, changing approach requires confirmation and is recorded in
activity. Existing approvals and artifacts are never deleted automatically.

---

## 25. Team Collaboration Flow

```text
Task owner creates cadence task
       |
       v
Assign reviewers by phase
+--------------------------------+
| Product / design reviewer      | -> Brief / Design
| Technical reviewer             | -> Plan
| Code owner                     | -> Changes
+--------------------------------+
       |
       v
Exec drafts artifact
       |
       v
Reviewer notification contains one next action
“Plan ready for review · estimated 6 min”
       |
       v
Reviewer opens shared artifact
       |
       +--> comment
       +--> request agent revision
       +--> approve
       |
       v
Task owner and agent continue
```

### Collaboration state

```text
ARTIFACT VERSION
plan.md v3
  - drafted by Exec
  - 4 comments by Sarah
  - 3 resolved
  - 1 blocking unresolved
  - approval pending: Tech Lead
  - shared with organization
```

Local-only projects must not pretend collaboration is active:

```text
Local task
[Share] -> “Connect a team workspace or publish the repository to invite reviewers.”
```

---

## 26. Notifications and Inbox

Notifications should be driven by required human action, not every agent event.

```text
NOTIFY
✓ Clarifying questions need answers
✓ Artifact ready for assigned reviewer
✓ Blocking comment or approval required
✓ Agent is blocked on a named person
✓ Code review requested
✓ CI failed after review
✓ PR ready to merge

DO NOT NOTIFY BY DEFAULT
× Agent opened a file
× Agent completed a tool call
× Artifact autosaved
× Card changed because the agent started the next phase
× Every comment reply when the thread is not assigned to the user
```

Compact inbox flow:

```text
Inbox
  +-- “Answer 3 questions · Resumable uploads”
  +-- “Review plan v3 · Billing export”
  +-- “Merge PR #482 · OAuth refresh”
```

---

## 27. Search and Command Palette

The existing command palette should become the fastest navigation layer across tasks and artifacts.

```text
⌘K
+----------------------------------------------------------------+
| Search projects, tasks, artifacts, files, and commands...      |
+----------------------------------------------------------------+
| TASKS                                                          |
| Resumable uploads                    desktop · Planning         |
|                                                                |
| ARTIFACTS                                                      |
| plan.md                             Resumable uploads           |
|                                                                |
| COMMANDS                                                       |
| New free-flow task                                           N |
| New planned task                                            ⇧N |
| Open project board                                            B |
| Review next artifact                                          R |
+----------------------------------------------------------------+
```

---

## 28. Empty, Loading, Error, and Offline States

### Empty board

```text
+---------------------------------------------------------------+
| No planned tasks yet                                          |
|                                                               |
| Use cadence when work benefits from a shared brief, plan, and |
| review. Free-flow tasks continue to work exactly as before.   |
|                                                               |
| [Create planned task] [Learn how cadence works]                |
+---------------------------------------------------------------+
```

### Artifact generation

```text
Plan
● Inspecting repository patterns
● Mapping affected files
○ Writing verification strategy

[Continue in background] [View agent activity] [Stop]
```

### Artifact generation failure

```text
Plan could not be completed
Repository indexing failed for packages/payments.

[Retry] [Open details] [Write plan manually] [Switch to free flow]
```

### Reviewer unavailable

```text
Approval waiting on Sarah · 2 days
[Remind] [Reassign] [Request exception]
```

### Offline/local state

```text
LOCAL ONLY
Artifacts, comments, and task state are stored on this machine.
Team review will sync when the workspace reconnects.
```

Conflicts should produce a version diff, never last-write-wins data loss.

---

## 29. Permission and Governance Model

```text
ACTION                         DEFAULT AUTHORITY
Create task                    Project member
Draft/revise artifact          Owner, editor, or assigned agent
Comment                        Project member/reviewer
Resolve own comment            Comment author
Resolve another’s comment      Task owner/reviewer policy
Approve design/plan            Assigned human reviewer
Start implementation           Owner after required approval
Approve code                   Assigned code reviewer
Merge                          Repository permission/policy
Override gate                  Explicit project role + recorded reason
```

Agent approval can supplement human review, but should not impersonate a human approval.

```text
✓ Agent review passed
○ Human approval pending
```

---

## 30. End-to-End Master Flow

```text
                                  EXEC CODE
                                      |
                                      v
                           Import or open project
                 +--------------------+--------------------+
                 |                    |                    |
             New project          GitHub repo          Local folder
                 +--------------------+--------------------+
                                      |
                                      v
                            Describe desired outcome
                                      |
                                      v
                              Choose approach
             +------------------------+-------------------------+
             |                        |                         |
             v                        v                         v
         FREE FLOW               PLAN & BUILD              FULL DESIGN
             |                        |                         |
             |                    brief.md                  brief.md
             |                        |                         |
             |                        |                     research.md
             |                        |                         |
             |                        |                      design.md
             |                        |                         |
             |                        |                  [human approval]
             |                        |                         |
             |                     plan.md <-------------------+
             |                        |
             |                  comments / revisions
             |                        |
             |                  [human approval]
             |                        |
             +------------------------+-------------------------+
                                      |
                                      v
                        Create task worktree when needed
                                      |
                                      v
                            Agent / human implements
                                      |
                         +------------+-------------+
                         |                          |
                         v                          v
                  Progress updates             Blocker found
                         |                          |
                         |                  Human next action
                         |                          |
                         +------------+-------------+
                                      |
                                      v
                          Verification + evidence
                                      |
                                      v
                          Code review / agent review
                         +------------+-------------+
                         |                          |
                  changes requested             approved
                         |                          |
                         +-----> implement ----------+
                                                    |
                                                    v
                                             PR / local accept
                                                    |
                                            +-------+-------+
                                            |               |
                                         CI fails         merged
                                            |               |
                                            +-> fix          v
                                                           DONE
                                                    artifacts retained
                                                    worktree cleanup
                                                    follow-up task
```

---

## 31. One-Screen State Transition Summary

```text
                           +-----------+
                           |  BACKLOG  |
                           +-----+-----+
                                 |
                         start cadence
                                 |
                                 v
+----------------+       +------+-------+       +------------------+
| Archived       |<------|   PLANNING   |------>| Ready to build   |
| cancelled      |       | artifacts +  | approve plan            |
+----------------+       | approvals    |       +--------+---------+
                         +------+-------+                |
                                ^                        v
                                |                +-------+---------+
                         material plan change     |  IN PROGRESS   |
                                |                | build / verify |
                                +----------------+-------+---------+
                                                         |
                                                  request review
                                                         |
                                                         v
                                                 +-------+--------+
                                      changes    |     REVIEW     |
                                  +--------------| code / PR / CI |
                                  |              +-------+--------+
                                  |                      |
                                  v                    merge
                           +------+-------+              |
                           | IN PROGRESS  |              v
                           +--------------+       +------+------+
                                                  |    DONE     |
                                                  +-------------+

BLOCKED is an overlay on Planning, In Progress, or Review—not a separate lifecycle destination.
```

---

## 32. Recommended V1 Scope

```text
V1 — SHIP THE CORE LOOP

[1] Per-task approach: Free flow | Plan & build | Full design
[2] Project board: Backlog | Planning | In Progress | Review | Done
[3] Task Overview with clear next action
[4] Markdown artifacts: brief, research, design, plan, verification
[5] Artifact versions, inline comments, request changes, human approval
[6] Approved artifact injected into implementation context
[7] One task -> one worktree -> many sessions/tabs
[8] Existing Files / Changes / Review / Terminal integration
[9] Promote free-flow task to cadence
[10] PR link and completion evidence
```

```text
NOT V1

- Custom visual workflow builder
- Organization-wide portfolio planning
- Sprint estimation, story points, burndown charts
- Automatic multi-agent swarms for every task
- Dozens of artifact templates
- Replacement for Linear/Jira/GitHub Issues
- Mandatory cadence for every repository
- A second, disconnected diff/review implementation
```

---

## 33. Rollout Sequence

```text
PHASE 1 — PERSONAL CADENCE
Task mode + artifacts + approvals + derived status
Local board; one user; existing worktree/editor shell

          |
          v

PHASE 2 — TEAM REVIEW
Shared task links + reviewers + inline comments + notifications
Approval history and artifact version synchronization

          |
          v

PHASE 3 — DELIVERY LOOP
GitHub PR/CI linkage + verification evidence + merge completion
Independent agent review as an opt-in policy

          |
          v

PHASE 4 — INTEGRATIONS, ONLY IF DEMANDED
Linear/Jira import and status sync
Saved organization cadence templates
Cross-project portfolio view
```

---

## 34. Success Measures

```text
FAST-PATH HEALTH
- Median time from project open to first agent run does not regress for free flow
- Free-flow completion rate remains stable

PLANNING VALUE
- Percentage of cadence plans approved without major implementation rework
- Material scope changes found before implementation
- Artifact review turnaround time

DELIVERY QUALITY
- Review cycles per task
- CI pass rate on first review request
- Reopened / reverted work
- Acceptance criteria verified before merge

COLLABORATION
- Tasks with a named reviewer
- Blocking comments resolved before build
- Time spent waiting for human action

GUARDRAIL
- Cadence abandonment rate
- Percentage of users switching back to free flow
- User-reported “too much process” rate
```

The primary outcome is not “more artifacts created.” It is:

```text
More consequential work reaches implementation with shared understanding,
and reaches merge with visible proof, without slowing down small work.
```

---

## 35. Final Recommended Experience

```text
TODAY
Project -> thread/worktree -> chat -> changes

PROPOSED
Project -> task/worktree -> choose only the structure the work deserves
                         |
             +-----------+-----------+
             |                       |
          free flow                 cadence
             |                       |
          build now           align -> approve -> build
             |                       |
             +-----------+-----------+
                         |
                  verify -> review -> ship
```

The winning design is not “put Kanban in Exec.” It is to make the **Task** the durable bridge
between intent and shipped code, then let Kanban, artifacts, approvals, sessions, worktrees, diffs,
and PRs become coherent views of that same task.

Cadence is valuable precisely because it is available when the work deserves it—and invisible
when it does not.
