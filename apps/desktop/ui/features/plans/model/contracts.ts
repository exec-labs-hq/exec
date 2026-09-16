/** Canonical cloud plan DTOs used by the Plans feature API and surfaces. */
export type PlanStatus =
  | 'backlog'
  | 'planning'
  | 'in_progress'
  | 'review'
  | 'done'
  | 'blocked';

export type PlanPriority = 'none' | 'low' | 'medium' | 'high' | 'urgent';

export type SubPlanKind = 'implementation' | 'verification';
export type SubPlanStatus = 'todo' | 'in_progress' | 'done' | 'blocked';
export type SubPlanAttention = 'none' | 'needs_evidence' | 'ambiguous_id' | 'orphaned';

export interface RemotePlan {
  id: string;
  organizationId: string;
  cloudRepositoryId: string;
  ownerUserId: string;
  title: string;
  slug: string;
  status: PlanStatus;
  priority: PlanPriority;
  branch: string;
  baseCommit?: string;
  confirmedPlanRevisionId?: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  repositoryName: string;
  canonicalRemote: string;
  repositoryOrigin: string;
}

export interface RemoteSubPlan {
  id: string;
  planId: string;
  execTaskId: string;
  title: string;
  position: number;
  kind: SubPlanKind;
  status: SubPlanStatus;
  attention: SubPlanAttention;
  evidence?: string;
  version: number;
  updatedAt: string;
}

export interface PlanReviewer {
  id: string;
  planId: string;
  kind: 'human' | 'ai';
  userId?: string;
  harnessId?: string;
  modelId?: string;
  state: 'invited' | 'active';
  createdAt: string;
}

export type CommentState = 'open' | 'resolved';

export interface PlanComment {
  id: string;
  planId: string;
  planRevisionId: string;
  parentCommentId?: string;
  source: 'human' | 'ai';
  authorUserId?: string;
  authorRef: string;
  anchorSection: string;
  anchorSelection: string;
  body: string;
  severity?: 'low' | 'med' | 'high';
  suggestedFix?: string;
  aiRunId?: string;
  state: CommentState;
  resolvedByUserId?: string;
  resolvedAt?: string;
  createdAt: string;
}

export interface PlanReview {
  id: string;
  planId: string;
  planRevisionId: string;
  reviewerUserId?: string;
  kind: 'human' | 'ai';
  verdict: 'approved' | 'changes_requested';
  aiRunId?: string;
  createdAt: string;
}

export interface PlanReviewRun {
  id: string;
  planId: string;
  batchId: string;
  planRevisionId: string;
  harnessId: string;
  modelId: string;
  reviewerOrder: number;
  commentLimit: number;
  state: 'queued' | 'running' | 'succeeded' | 'failed' | 'stopped';
  reasonCode?: string;
  createdAt: string;
  completedAt?: string;
}

export interface PlanReviewBatch {
  id: string;
  organizationId: string;
  planId: string;
  planRevisionId: string;
  planDigest: string;
  createdByUserId: string;
  createdAt: string;
  state: 'running' | 'completed';
  completedAt?: string;
}

export interface PlanDetail {
  plan: RemotePlan;
  subPlans: RemoteSubPlan[];
  confirmedPlanBody?: string;
  reviewers: PlanReviewer[];
  comments: PlanComment[];
  reviews: PlanReview[];
  reviewRuns: PlanReviewRun[];
  reviewBatches: PlanReviewBatch[];
}

export interface PlanListPage {
  plans: RemotePlan[];
  nextCursor: string;
}

/** Portable input. Its id lets a retried create return the same plan. */
export interface CreatePlanInput {
  id: string;
  title: string;
  slug: string;
  canonicalRemote: string;
  repositoryOrigin: 'remote' | 'local';
  repositoryName: string;
  branch: string;
  baseCommit: string;
}
