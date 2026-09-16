/** Narrow, Node-safe Composer context port for other feature owners. */
export {
  FIX_REVIEW_FINDING_PROMPT,
  SEND_FAILURE_FALLBACK,
  reviewFindingContext,
  reviewFindingGroupContext,
  withContext,
} from '../model/context.js';
export type {
  ComposerContextItem,
  ComposerSendFailure,
  ComposerSubmitRequest,
} from '../model/context.js';
