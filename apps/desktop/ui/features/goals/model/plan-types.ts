/**
 * Legacy type facade for unchanged Plan surfaces.
 *
 * Canonical cloud and disk-projector contracts live in the Plans feature.
 */
export type {
  CommentState,
  CreatePlanInput,
  PlanDetail,
  PlanListPage,
  PlanPriority,
  PlanStatus,
  PlanComment,
  PlanReview,
  PlanReviewBatch,
  PlanReviewRun,
  PlanReviewer,
  RemotePlan,
  RemoteSubPlan,
  SubPlanAttention,
  SubPlanKind,
  SubPlanStatus,
} from './contracts.js';

export type {
  AIReviewPreparation,
  CurrentTaskDeclaration,
  CurrentTaskRead,
  IngestResult,
  PlanContentDriftResult,
  PlanGitPropagationObservation,
  PlanGitPropagationState,
  PlanWorkContext,
  PlanWorkState,
  PlanWorkTask,
  PublishDocumentInput,
  PublishResult,
  PublishSubPlanInput,
  WorkingPlanReadResult,
  WorkingPlanWriteResult,
} from './projector.js';
