/** Narrow shared document-canvas port for feature consumers. */
export {
  APPEND_HIGHLIGHT_MS,
  HEADING_SCROLL_OFFSET,
  useCanvas,
} from './useCanvas.js';
export { PlanCanvas } from './PlanCanvas.js';
export type { PlanCanvasProps } from './PlanCanvas.js';
export { BLOCK_LANE_WIDTH, PROSE_WIDTH } from './theme/public.js';
export { withoutTaskMarkers } from './decorations/concealMarkers.js';
export type {
  CanvasApi,
  CanvasBinding,
  CanvasDisplay,
  EditorRange,
  UseCanvasOptions,
} from './useCanvas.js';
export type {
  CanvasBlock,
  CanvasBlockKind,
  CanvasHeading,
  CanvasStructure,
} from './structure/model.js';
export {
  deriveStructure,
  EMPTY_STRUCTURE,
} from './structure/model.js';
export { describeRefusal } from './protocol/edits.js';
