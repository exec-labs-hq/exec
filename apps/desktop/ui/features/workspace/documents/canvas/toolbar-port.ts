/**
 * The intentionally small Canvas seam used by document toolbar controls.
 *
 * Canvas is still completing its own migration. The toolbar depends only on
 * selection transforms and its editing API, never on a Canvas implementation.
 */
export type { CanvasApi } from './model/contracts.js';
export type { TextRange } from './markdown-ops.js';
export {
  insertLink,
  toggleInlineMark,
  toggleLinePrefix,
} from './markdown-ops.js';
