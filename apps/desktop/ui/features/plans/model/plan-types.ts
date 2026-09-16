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
  PlanBaseDrift,
  PlanContentDriftResult,
  PlanGitPropagationObservation,
  PlanGitPropagationState,
  PlanImplementationWorktreeRecord,
  PlanWorkContext,
  PlanWorkState,
  PlanWorkTask,
  PlanWorktreeBindingRecord,
  PublishDocumentInput,
  PublishResult,
  PublishSubPlanInput,
  WorkingPlanReadResult,
  WorkingPlanWriteResult,
  WorktreePlan,
} from './projector.js';
