export {
  MAX_ATTACHMENTS,
  MAX_PATH_LENGTH,
  LARGE_PASTE_CHARACTER_THRESHOLD,
  PASTED_TEXT_ATTACHMENT_NAME,
} from './model/contracts.js';
export type {
  ParsedAttachment,
  ParsedMessageAttachments,
  PromptAttachment,
  PromptPastedTextAttachment,
  PromptPathAttachment,
} from './model/contracts.js';
export {
  attachmentNameFromPath,
  createPastedTextAttachment,
  createPromptAttachment,
  isAttachmentPath,
  mergeAttachments,
  mergePastedTextAttachment,
  normalizeAttachmentPath,
  removeAttachment,
  splitAttachmentName,
} from './model/attachment-state.js';
export {
  formatAttachmentDisplayForSubmit,
  formatAttachmentsForSubmit,
  formatPathAttachmentsForSubmit,
  parseMessageAttachments,
  pastedTextAttachments,
  utf8ByteLength,
} from './model/attachment-format.js';
export { extractPathsFromDataTransfer, extractPathsFromText } from './model/path-extraction.js';
export { useTauriFileDrop } from './runtime/useTauriFileDrop.js';
export { PromptAttachmentChips } from './components/PromptAttachmentChips.js';
export type { PromptAttachmentChipsProps } from './components/PromptAttachmentChips.js';
