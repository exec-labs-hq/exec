/** Shared limits and value contracts for draft prompt attachments. */
export const MAX_ATTACHMENTS = 10;
export const MAX_PATH_LENGTH = 4096;
export const LARGE_PASTE_CHARACTER_THRESHOLD = 200;

/** The content-free label shown for a private pasted-text artifact. */
export const PASTED_TEXT_ATTACHMENT_NAME = 'Pasted text.txt';

export interface PromptPathAttachment {
  kind: 'path';
  /** Stable id so a duplicate path is one chip and removal is precise. */
  id: string;
  /** Absolute or home-relative reference as the person supplied it, trimmed. */
  path: string;
  /** Last segment for the chip label. */
  name: string;
}

export interface PromptPastedTextAttachment {
  kind: 'pasted-text';
  /** Stable id so removal is precise. */
  id: string;
  /** Fixed file-style label shown without exposing clipboard contents. */
  name: typeof PASTED_TEXT_ATTACHMENT_NAME;
  /** Original clipboard text, held only until the attachment is sent or removed. */
  text: string;
}

export type PromptAttachment = PromptPathAttachment | PromptPastedTextAttachment;

export interface ParsedAttachment {
  raw: string;
  name: string;
  path?: string;
  isPastedText: boolean;
}

export interface ParsedMessageAttachments {
  hasAttachments: boolean;
  attachments: ParsedAttachment[];
  cleanPrompt: string;
}
