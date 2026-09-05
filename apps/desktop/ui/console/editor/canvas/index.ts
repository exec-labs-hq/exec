/**
 * The Plan Canvas: a structured, extensible markdown document surface.
 *
 * `plan.md` on disk stays the only source of truth. Everything this module adds
 * - rendered diagrams, a derived outline, an addressed edit protocol - is
 * derived from those bytes and never persisted alongside them.
 */
export { PlanCanvas, type PlanCanvasProps } from './PlanCanvas.js';
export {
  useCanvas,
  APPEND_HIGHLIGHT_MS,
  HEADING_SCROLL_OFFSET,
  type CanvasApi,
  type CanvasDisplay,
  type EditorRange,
  type UseCanvasOptions,
} from './useCanvas.js';
export {
  applyPlanEdits,
  describeRefusal,
  type PlanEdit,
  type PlanEditRefusal,
  type PlanEditResult,
} from './protocol/edits.js';
export {
  blockAt,
  blockByAddress,
  deriveStructure,
  headingAt,
  EMPTY_STRUCTURE,
  type CanvasBlock,
  type CanvasBlockKind,
  type CanvasHeading,
  type CanvasStructure,
} from './structure/model.js';
export { contentHash } from './structure/hash.js';
export { withoutTaskMarkers } from './decorations/concealMarkers.js';
export { appendHighlight, setAppendHighlight } from './decorations/appendHighlight.js';
export {
  languageOf,
  modalityFor,
  registerModality,
  type BlockModality,
  type BlockRenderContext,
  type BlockRenderResult,
} from './blocks/registry.js';
export {
  insertLink,
  toggleInlineMark,
  toggleLinePrefix,
  type InlineMark,
  type LinePrefix,
  type TextRange,
} from './markdown-ops.js';
export { PROSE_WIDTH, BLOCK_LANE_WIDTH } from './theme.js';
