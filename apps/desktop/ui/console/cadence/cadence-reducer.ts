import type {
  CadenceAction,
  CadencePersona,
  CadenceState,
  CadenceTask,
} from "./cadence-model.js";

function actor(state: CadenceState, expected: CadencePersona): boolean {
  return state.persona === expected;
}
function updateTask(
  state: CadenceState,
  taskId: string,
  change: (task: CadenceTask) => CadenceTask,
): CadenceState {
  return {
    ...state,
    tasks: state.tasks.map((task) =>
      task.id === taskId ? change(task) : task,
    ),
  };
}
function allVerified(task: CadenceTask): boolean {
  return (
    task.verification.length > 0 &&
    task.verification.every((item) => item.state === "passed")
  );
}
export function mergeBlocker(task: CadenceTask): string | null {
  if (task.planApprovedVersion !== task.planVersion)
    return "Plan approval is stale";
  if (!allVerified(task)) return "Verification is incomplete";
  if (task.comments.some((comment) => comment.state === "open"))
    return "Review comments remain open";
  if (task.codeApprovedRevision !== task.codeRevision)
    return "Waiting for reviewer approval";
  if (task.ciState !== "passed") return "Required CI has not passed";
  return null;
}

export function cadenceReducer(
  state: CadenceState,
  action: CadenceAction,
): CadenceState {
  switch (action.type) {
    case "SET_PERSONA":
      return { ...state, persona: action.persona, proposedRevision: null };
    case "SET_FILTERS":
      return { ...state, filters: { ...state.filters, ...action.filters } };
    case "SELECT_TASK":
      return { ...state, selectedTaskId: action.taskId };
    case "REVIEWER_ADD_COMMENT":
      if (!actor(state, "reviewer") || !action.body.trim()) return state;
      return updateTask(state, action.taskId, (task) =>
        !task.planReviewRequested
          ? task
          : {
              ...task,
              comments: [
                ...task.comments,
                {
                  id: `comment-${Date.now()}`,
                  sectionId: action.sectionId,
                  selectedText: action.selectedText,
                  body: action.body.trim(),
                  authorId: task.reviewerId,
                  createdAt: Date.now(),
                  state: "open",
                  selectedByOwner: false,
                },
              ],
            },
      );
    case "OWNER_TOGGLE_COMMENT":
      if (!actor(state, "owner")) return state;
      return updateTask(state, action.taskId, (task) => ({
        ...task,
        comments: task.comments.map((comment) =>
          comment.id === action.commentId && comment.state === "open"
            ? { ...comment, selectedByOwner: !comment.selectedByOwner }
            : comment,
        ),
      }));
    case "OWNER_REQUEST_REVISION": {
      if (!actor(state, "owner")) return state;
      const task = state.tasks.find((item) => item.id === action.taskId);
      const selected =
        task?.comments.filter(
          (comment) => comment.state === "open" && comment.selectedByOwner,
        ) ?? [];
      if (!task || selected.length === 0) return state;
      return {
        ...state,
        proposedRevision: {
          taskId: task.id,
          fromVersion: task.planVersion,
          addressedCommentIds: selected.map((comment) => comment.id),
          additions: selected.map((comment) => ({
            sectionId: comment.sectionId,
            text:
              comment.id === "c1"
                ? "If migration initialization fails, retain the previous schema and surface a recoverable startup error."
                : "Verify that cancelling a restored upload removes its persisted checkpoint.",
          })),
        },
      };
    }
    case "OWNER_ACCEPT_REVISION": {
      if (
        !actor(state, "owner") ||
        !state.proposedRevision ||
        state.proposedRevision.taskId !== action.taskId
      )
        return state;
      const revision = state.proposedRevision;
      return {
        ...updateTask(state, action.taskId, (task) => ({
          ...task,
          planVersion: task.planVersion + 1,
          planReviewRequested: false,
          planApprovedVersion: null,
          phase: "Draft revised",
          comments: task.comments.map((comment) =>
            revision.addressedCommentIds.includes(comment.id)
              ? { ...comment, state: "addressed", selectedByOwner: false }
              : comment,
          ),
          planSections: task.planSections.map((section) => {
            const additions = revision.additions.filter(
              (item) => item.sectionId === section.id,
            );
            return additions.length
              ? {
                  ...section,
                  markdown: `${section.markdown}\n${additions.map((item) => `\n- ${item.text}`).join("")}`,
                }
              : section;
          }),
        })),
        proposedRevision: null,
      };
    }
    case "OWNER_REJECT_REVISION":
      return actor(state, "owner")
        ? { ...state, proposedRevision: null }
        : state;
    case "OWNER_REREQUEST_PLAN_REVIEW":
      if (!actor(state, "owner")) return state;
      return updateTask(state, action.taskId, (task) => ({
        ...task,
        planReviewRequested: true,
        phase: "Review requested",
      }));
    case "REVIEWER_APPROVE_PLAN":
      if (!actor(state, "reviewer")) return state;
      return updateTask(state, action.taskId, (task) =>
        task.planReviewRequested &&
        !task.comments.some((comment) => comment.state === "open")
          ? {
              ...task,
              planReviewRequested: false,
              planApprovedVersion: task.planVersion,
              phase: "Ready to implement",
            }
          : task,
      );
    case "OWNER_START_IMPLEMENTATION":
      if (!actor(state, "owner")) return state;
      return updateTask(state, action.taskId, (task) =>
        task.planApprovedVersion === task.planVersion
          ? {
              ...task,
              status: "in_progress",
              phase: "Phase 1 of 4",
              worktree: task.worktree ?? {
                branch: `exec/task/${task.id}`,
                path: `/mock/.exec-threads/${task.id}`,
              },
            }
          : task,
      );
    case "HARNESS_SET_VERIFICATION":
      return updateTask(state, action.taskId, (task) => ({
        ...task,
        verification: task.verification.map((item) =>
          item.id === action.itemId
            ? {
                ...item,
                state: action.state,
                evidence:
                  action.state === "passed"
                    ? "Passed · dummy evidence"
                    : item.evidence,
              }
            : item,
        ),
      }));
    case "OWNER_REQUEST_CODE_REVIEW":
      if (!actor(state, "owner")) return state;
      return updateTask(state, action.taskId, (task) =>
        allVerified(task)
          ? {
              ...task,
              status: "review",
              phase: "Code review requested",
              codeReviewRequested: true,
              ciState: "running",
            }
          : task,
      );
    case "REVIEWER_APPROVE_CODE":
      if (!actor(state, "reviewer")) return state;
      return updateTask(state, action.taskId, (task) =>
        task.codeReviewRequested
          ? {
              ...task,
              codeApprovedRevision: task.codeRevision,
              phase: "Approved · CI pending",
            }
          : task,
      );
    case "HARNESS_SET_CI":
      return updateTask(state, action.taskId, (task) => ({
        ...task,
        ciState: action.state,
        phase: action.state === "passed" ? "Ready to merge" : task.phase,
      }));
    case "HARNESS_MOVE_TASK": {
      // Demo-only board move: reorder the task list and set its status so the
      // Kanban drag/drop persists. Not a cadence state transition.
      const moving = state.tasks.find((task) => task.id === action.taskId);
      if (!moving) return state;
      const updated = {
        ...moving,
        status: action.toStatus,
        updatedAt: Date.now(),
      };
      const rest = state.tasks.filter((task) => task.id !== action.taskId);
      const at = action.beforeTaskId
        ? rest.findIndex((task) => task.id === action.beforeTaskId)
        : -1;
      const insertAt = at >= 0 ? at : rest.length;
      return {
        ...state,
        tasks: [...rest.slice(0, insertAt), updated, ...rest.slice(insertAt)],
      };
    }
    case "OWNER_MERGE":
      if (!actor(state, "owner")) return state;
      return updateTask(state, action.taskId, (task) =>
        mergeBlocker(task) === null
          ? {
              ...task,
              status: "done",
              phase: "Merged PR 483",
              pullRequest: { number: 483, state: "merged" },
            }
          : task,
      );
    default:
      return state;
  }
}
