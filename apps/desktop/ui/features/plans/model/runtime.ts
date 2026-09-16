import type { OrganizationMember } from "../../organizations/public.js";
import type {
  CreatePlanInput,
  PlanDetail,
  PlanPriority,
  RemotePlan,
  RemoteSubPlan,
} from "./contracts.js";
import type { ServiceError } from "../../../platform/tauri/operations.js";

/** Load state for the org-scoped plan index the Artifacts library reads. */
export type PlansStatus = "idle" | "loading" | "ready" | "error";

/** What a Kanban card needs beyond the list row, cached per plan version. */
export interface PlanCardDetail {
  version: number;
  body: string | null;
  subPlans: RemoteSubPlan[];
  harness: { id: string; name: string } | null;
  commentsCount?: number;
  reviewState?: "in_review" | "approved" | "changes_requested" | "open" | null;
}

/** Device-local link from a plan to the worktree that owns its `.exec` files. */
export interface PlanWorktreeBinding {
  planId: string;
  repositoryId: string | null;
  worktreePath: string;
  slug: string;
  threadId: string | null;
}

export interface CadenceContextValue {
  organizationId: string | null;
  plans: RemotePlan[];
  plansStatus: PlansStatus;
  plansError: ServiceError | null;
  refreshPlans: () => Promise<void>;
  createPlan: (input: CreatePlanInput) => Promise<RemotePlan>;
  getPlanDetail: (planId: string) => Promise<PlanDetail>;
  bindPlanWorktree: (planId: string, binding: PlanWorktreeBinding) => Promise<void>;
  bindPlanRepository: (
    planId: string,
    binding: Omit<PlanWorktreeBinding, "threadId"> & { threadId: null },
  ) => void;
  getPlanBinding: (planId: string) => PlanWorktreeBinding | null;
  getPlanByThread: (threadId: string) => { planId: string; binding: PlanWorktreeBinding } | null;
  planCardDetail: (plan: RemotePlan) => PlanCardDetail | null;
  requestPlanCardDetail: (plan: RemotePlan) => void;
  setPlanPriority: (planId: string, priority: PlanPriority, expectedVersion: number) => Promise<void>;
  membersByUserId: Record<string, OrganizationMember>;
}

export function asPlanServiceError(error: unknown): ServiceError {
  if (error && typeof error === "object" && "code" in error && "message" in error) {
    return error as ServiceError;
  }
  return {
    code: "cloud_unavailable",
    message: "Couldn't load plans. Try again.",
    retryable: true,
  } as ServiceError;
}
