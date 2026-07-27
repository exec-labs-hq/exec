import type {
  CadenceState,
  CadenceStatus,
  CadenceTask,
  PlanSection,
  VerificationItem,
} from "./cadence-model.js";

const now = Date.now();
const MIN = 60_000;
const DAY = 24 * 60 * MIN;

const planSections: PlanSection[] = [
  {
    id: "summary",
    label: "Summary",
    markdown:
      "## Summary\n\n- Preserve upload progress across desktop restarts.\n- Resume from the last confirmed offset.\n- Keep the existing upload path unchanged.",
  },
  {
    id: "research",
    label: "Repository research",
    markdown:
      "## Context & repository research\n\n- `uploadManager.ts` owns upload lifecycle and retry state.\n- `store.rs` already provides versioned SQLite migrations.\n- `UploadPanel.tsx` has progress but no recovery state.\n- Integration fixtures cover interruption, not process restart.",
  },
  {
    id: "requirements",
    label: "Requirements",
    markdown:
      "## Requirements & scope\n\n- Resume from a persisted offset.\n- Restore checkpoints after restart.\n- Remove checkpoint data after completion or cancellation.\n- Preserve existing behavior. Multi-device resume is out of scope.",
  },
  {
    id: "design",
    label: "Design",
    markdown:
      "## Design\n\n- Save `{uploadId, path, offset, checksum}` after each confirmed chunk.\n- Restore pending checkpoints during upload-manager initialization.\n- Show `Ready to resume`, `Resuming`, and `Resume failed`.\n- Use a versioned migration and retain the previous schema on failure.",
  },
  {
    id: "implementation",
    label: "Implementation",
    markdown:
      "## Implementation\n\n- [ ] Add checkpoint migration and store methods — `store.rs`.\n- [ ] Add resume coordinator — `uploadManager.ts`.\n- [ ] Add recovery states — `UploadPanel.tsx`.\n- [ ] Add restart integration fixture.",
  },
  {
    id: "verification",
    label: "Verification",
    markdown:
      "## Verification\n\nCriteria are checked only after their method runs. Evidence stays one line.",
  },
  {
    id: "history",
    label: "Review history",
    markdown:
      "## Review history\n\n- v3 · Review requested from Sarah Chen · 4m ago",
  },
];

const verification: VerificationItem[] = [
  {
    id: "v1",
    criterion: "Interrupted upload resumes from the persisted offset.",
    method: "upload-resume.test.ts",
    state: "passed",
    evidence: "8/8 passed · demo revision 1",
  },
  {
    id: "v2",
    criterion: "Checkpoint survives application restart.",
    method: "desktop restart fixture",
    state: "passed",
    evidence: "2/2 passed",
  },
  {
    id: "v3",
    criterion: "Completion and cancellation remove checkpoint state.",
    method: "upload-cleanup.test.ts",
    state: "running",
  },
  {
    id: "v4",
    criterion: "Existing upload behavior remains green.",
    method: "npm test -- upload",
    state: "unchecked",
  },
  {
    id: "v5",
    criterion: "Migration succeeds from the previous schema.",
    method: "migration fixture",
    state: "unchecked",
  },
  {
    id: "v6",
    criterion: "Recovery states are clear in dark and light mode.",
    method: "manual visual QA",
    state: "unchecked",
  },
];

function task(
  input: Partial<CadenceTask> &
    Pick<
      CadenceTask,
      "id" | "repositoryId" | "title" | "summary" | "status" | "phase"
    >,
): CadenceTask {
  return {
    ownerId: "user-maajith",
    reviewerId: "user-sarah",
    planVersion: 3,
    planSections: planSections.map((section) => ({ ...section })),
    comments: [],
    verification: verification.map((item) => ({ ...item })),
    planReviewRequested: false,
    planApprovedVersion: null,
    codeRevision: 1,
    codeReviewRequested: false,
    codeApprovedRevision: null,
    ciState: "not_started",
    updatedAt: now,
    ...input,
  };
}

export function createCadenceFixtures(
  repositoryIds: string[] = ["p-exec", "p-tune"],
): CadenceState {
  const repo = repositoryIds[0] ?? "p-exec";
  const payments = repositoryIds[1] ?? repo;
  const tasks: CadenceTask[] = [
    task({
      id: "task-resumable",
      repositoryId: repo,
      title: "Resumable uploads",
      summary: "Preserve upload progress across desktop restarts.",
      status: "planning",
      phase: "Review requested",
      planReviewRequested: true,
      updatedAt: now - 4 * MIN,
      comments: [
        {
          id: "c1",
          sectionId: "design",
          selectedText: "Use a versioned migration",
          body: "Please make rollback behavior explicit if migration initialization fails.",
          authorId: "user-sarah",
          createdAt: now - 18 * MIN,
          state: "open",
          selectedByOwner: false,
        },
        {
          id: "c2",
          sectionId: "verification",
          selectedText: "Completion and cancellation remove checkpoint state.",
          body: "Add a test proving cancellation removes a restored checkpoint.",
          authorId: "user-sarah",
          createdAt: now - 14 * MIN,
          state: "open",
          selectedByOwner: false,
        },
      ],
    }),
    task({
      id: "task-auth",
      repositoryId: repo,
      title: "Refresh token recovery",
      summary: "Prevent concurrent refresh races after session expiry.",
      status: "in_progress",
      phase: "Phase 2 of 4",
      planVersion: 5,
      planApprovedVersion: 5,
      updatedAt: now - 11 * MIN,
      worktree: {
        branch: "exec/task/auth-refresh",
        path: "/mock/.exec-threads/auth-refresh",
      },
    }),
    task({
      id: "task-webhook",
      repositoryId: payments,
      title: "Webhook retry policy",
      summary: "Add bounded retries with idempotent delivery.",
      status: "review",
      phase: "Code review",
      planVersion: 2,
      planApprovedVersion: 2,
      codeReviewRequested: true,
      verification: verification.map((item) => ({
        ...item,
        state: "passed",
        evidence: "Passed · fixture evidence",
      })),
      updatedAt: now - 22 * MIN,
    }),
    task({
      id: "task-search",
      repositoryId: repo,
      title: "Search index cleanup",
      summary: "Remove stale entries after workspace deletion.",
      status: "done",
      phase: "Merged PR 482",
      planVersion: 4,
      planApprovedVersion: 4,
      codeApprovedRevision: 1,
      ciState: "passed",
      pullRequest: { number: 482, state: "merged" },
      updatedAt: now - DAY,
    }),
    task({
      id: "task-pause",
      repositoryId: repo,
      title: "Pause upload controls",
      summary: "Pause and resume uploads from the transfer row.",
      status: "backlog",
      phase: "Not started",
      updatedAt: now - 2 * DAY,
    }),
  ];
  return {
    persona: "owner",
    people: [
      { id: "user-maajith", name: "A Maajith", initials: "AM", title: "Owner" },
      {
        id: "user-sarah",
        name: "Sarah Chen",
        initials: "SC",
        title: "Staff Engineer",
      },
    ],
    tasks,
    filters: { repositoryId: "all", ownership: "all", query: "" },
    selectedTaskId: tasks[0]?.id ?? null,
    proposedRevision: null,
  };
}

export function createEmptyCadenceState(): CadenceState {
  return {
    persona: "owner",
    people: [],
    tasks: [],
    filters: { repositoryId: "all", ownership: "all", query: "" },
    selectedTaskId: null,
    proposedRevision: null,
  };
}

export const CADENCE_COLUMNS: Array<{ id: CadenceStatus; label: string }> = [
  { id: "backlog", label: "Backlog" },
  { id: "planning", label: "Planning" },
  { id: "in_progress", label: "In progress" },
  { id: "review", label: "Review" },
  { id: "done", label: "Done" },
];
