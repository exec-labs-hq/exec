/** Final public projection contract for durable harness transcript rendering. */
export {
  artifactFileName,
  artifactPresentation,
  genericContentFallback,
  inspectableContent,
} from './content.js';
export type { ArtifactPresentation } from './content.js';
export { formatTurnOutcome, turnOutcome } from './outcomes.js';
export {
  buildHarnessTranscript,
  harnessErrorMessage,
  parseHarnessActivity,
  transcriptEntryKey,
} from './projection.js';
export type {
  FormattedTurnOutcome,
  GenericContentFallback,
  HarnessTranscriptEntry,
  HarnessTranscriptRow,
  HarnessTranscriptStandalone,
  HarnessTranscriptTurn,
  HarnessTurnStatus,
} from './contracts.js';
export {
  appendTurnDeltaTail,
  applyDeltaFragments,
  createTurnDeltaTail,
  MAX_DELTA_TAIL_BYTES,
  MAX_VISIBLE_DELTA_TAILS,
  newestAssistantSequence,
  savedAssistantItemIds,
  visibleDeltaTails,
} from '../stream.js';
export type { DeltaFragment, TurnDeltaTail } from '../stream.js';
export {
  LIVE_TAIL_THRESHOLD_PX,
  nextTranscriptLiveTailState,
} from '../live-tail.js';
