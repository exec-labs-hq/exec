/**
 * Bounded, pure transcript tool-content presentation.
 *
 * This module projects vendor payloads into safe, truthful display data without
 * depending on React, platform clients, or the legacy Console surface.
 */
export {
  FULL_INLINE_LINE_LIMIT,
  INLINE_LINE_BUDGET,
} from './tool-presentation/contracts.js';
export type {
  PresentedBlock,
  PresentedLine,
  PresentedTone,
} from './tool-presentation/contracts.js';
export {
  blockTitle,
  isHiddenBlock,
  isPrimaryTextBlock,
  presentBlock,
} from './tool-presentation/blocks.js';
export { extractFailureText, unwrapPayload } from './tool-presentation/payload.js';
export { isToolInput, presentToolBlock, toolIoSections } from './tool-presentation/io.js';
export { presentToolSection } from './tool-presentation/section.js';
export type { ToolIoSection } from './tool-presentation/io.js';
export { decodeBase64Text, formatByteCount, toolChipText, toolFailureNote } from './tool-presentation/format.js';
