/** Narrow, Node-safe Composer context port for other feature owners. */
export {
  SEND_FAILURE_FALLBACK,
  withContext,
} from '../model/context.js';
export type {
  ComposerContextItem,
  ComposerSendFailure,
  ComposerSubmitRequest,
} from '../model/context.js';
export { MENTION_ROWS } from '../model/composer-ports.js';
export type {
  ComposerAccessoryContext,
  ComposerMentionOption,
  ComposerMentionResult,
  ComposerMentionSource,
  ComposerSelectorAccessory,
  ComposerSwarmPort,
} from '../model/composer-ports.js';
export type { ComposerContextGlyph } from '../model/context.js';
export type { PromptPastedTextAttachment } from '../attachments/public.js';
export type { ComposerDraftAck, ComposerDraftRequest } from '../model/draft-request.js';
