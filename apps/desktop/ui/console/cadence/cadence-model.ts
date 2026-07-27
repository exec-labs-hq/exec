export type CadenceStatus =
  "backlog" | "planning" | "in_progress" | "review" | "done";
export type CadencePersona = "owner" | "reviewer";
export type VerificationState =
  "unchecked" | "running" | "passed" | "failed" | "blocked";
export type PlanSectionId =
  | "summary"
  | "research"
  | "requirements"
  | "design"
  | "implementation"
  | "verification"
  | "history";

export interface CadencePerson {
  id: string;
  name: string;
  initials: string;
  title: string;
}
export interface PlanSection {
  id: PlanSectionId;
  label: string;
  markdown: string;
}
export interface PlanComment {
  id: string;
  sectionId: PlanSectionId;
  selectedText: string;
  body: string;
  authorId: string;
  createdAt: number;
  state: "open" | "addressed";
  selectedByOwner: boolean;
}
export interface VerificationItem {
  id: string;
  criterion: string;
  method: string;
  state: VerificationState;
  evidence?: string;
}
export interface CadenceTask {
  id: string;
  repositoryId: string;
  title: string;
  summary: string;
  status: CadenceStatus;
  phase: string;
  ownerId: string;
  reviewerId: string;
  planVersion: number;
  planSections: PlanSection[];
  comments: PlanComment[];
  verification: VerificationItem[];
  planReviewRequested: boolean;
  planApprovedVersion: number | null;
  codeRevision: number;
  codeReviewRequested: boolean;
  codeApprovedRevision: number | null;
  ciState: "not_started" | "running" | "passed" | "failed";
  updatedAt: number;
  worktree?: { branch: string; path: string };
  pullRequest?: { number: number; state: "open" | "merged" };
}
export interface CadenceFilters {
  repositoryId: string | "all";
  ownership: "all" | "owned" | "review_requested";
  query: string;
}
export interface ProposedRevision {
  taskId: string;
  fromVersion: number;
  addressedCommentIds: string[];
  additions: Array<{ sectionId: PlanSectionId; text: string }>;
}
export interface CadenceState {
  persona: CadencePersona;
  people: CadencePerson[];
  tasks: CadenceTask[];
  filters: CadenceFilters;
  selectedTaskId: string | null;
  proposedRevision: ProposedRevision | null;
}
export type CadenceAction =
  | { type: "SET_PERSONA"; persona: CadencePersona }
  | { type: "SET_FILTERS"; filters: Partial<CadenceFilters> }
  | { type: "SELECT_TASK"; taskId: string }
  | {
      type: "REVIEWER_ADD_COMMENT";
      taskId: string;
      sectionId: PlanSectionId;
      body: string;
      selectedText: string;
    }
  | { type: "OWNER_TOGGLE_COMMENT"; taskId: string; commentId: string }
  | { type: "OWNER_REQUEST_REVISION"; taskId: string }
  | { type: "OWNER_ACCEPT_REVISION"; taskId: string }
  | { type: "OWNER_REJECT_REVISION" }
  | { type: "OWNER_REREQUEST_PLAN_REVIEW"; taskId: string }
  | { type: "REVIEWER_APPROVE_PLAN"; taskId: string }
  | { type: "OWNER_START_IMPLEMENTATION"; taskId: string }
  | {
      type: "HARNESS_SET_VERIFICATION";
      taskId: string;
      itemId: string;
      state: VerificationState;
    }
  | { type: "OWNER_REQUEST_CODE_REVIEW"; taskId: string }
  | { type: "REVIEWER_APPROVE_CODE"; taskId: string }
  | { type: "HARNESS_SET_CI"; taskId: string; state: CadenceTask["ciState"] }
  | {
      type: "HARNESS_MOVE_TASK";
      taskId: string;
      toStatus: CadenceStatus;
      beforeTaskId: string | null;
    }
  | { type: "OWNER_MERGE"; taskId: string };

export type CadenceRoute =
  | { kind: "new" }
  | { kind: "kanban" }
  | { kind: "artifacts" }
  | { kind: "task"; taskId: string }
  | { kind: "plan"; taskId: string }
  | { kind: "canvas"; taskId: string }
  | { kind: "review"; taskId: string };

export function parseCadenceRoute(route: string): CadenceRoute | null {
  if (route === "new") return { kind: "new" };
  if (route === "kanban") return { kind: "kanban" };
  if (route === "artifacts") return { kind: "artifacts" };
  const separator = route.indexOf(":");
  if (separator < 0) return null;
  const kind = route.slice(0, separator);
  const taskId = route.slice(separator + 1);
  if (!taskId) return null;
  if (kind === "cadence-task") return { kind: "task", taskId };
  if (kind === "cadence-plan") return { kind: "plan", taskId };
  if (kind === "cadence-canvas") return { kind: "canvas", taskId };
  if (kind === "cadence-review") return { kind: "review", taskId };
  return null;
}
