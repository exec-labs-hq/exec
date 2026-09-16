import {
  PASTED_TEXT_ATTACHMENT_NAME,
  type ParsedAttachment,
  type ParsedMessageAttachments,
  type PromptAttachment,
  type PromptPastedTextAttachment,
  type PromptPathAttachment,
} from './contracts.js';
import { attachmentNameFromPath } from './attachment-state.js';

function attachmentHeading(count: number): string {
  return count === 1 ? 'Attached 1 file:' : `Attached ${count} files:`;
}

const ATTACHMENT_HEADING_PATTERN = /^Attached \d+ files?:\r?\n/;

/** UTF-8 byte length, matching the native artifact store's unit. */
export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function attachmentsBlock(attachments: readonly PromptAttachment[]): string {
  if (attachments.length === 0) return '';
  return [
    attachmentHeading(attachments.length),
    ...attachments.map((item) => (
      item.kind === 'pasted-text' ? `${item.name}:\n${item.text}` : item.path
    )),
  ].join('\n');
}

/** Returns private pasted bodies for native artifact hand-off only. */
export function pastedTextAttachments(
  attachments: readonly PromptAttachment[],
): PromptPastedTextAttachment[] {
  return attachments.filter(
    (attachment): attachment is PromptPastedTextAttachment => attachment.kind === 'pasted-text',
  );
}

/** Existing file attachments remain direct path references in the agent prompt. */
export function formatPathAttachmentsForSubmit(
  attachments: readonly PromptAttachment[],
  typedValue: string,
): string {
  return formatAttachmentsForSubmit(
    attachments.filter(
      (attachment): attachment is PromptPathAttachment => attachment.kind === 'path',
    ),
    typedValue,
  );
}

/** Formats a transcript-safe attachment display without pasting private bodies. */
export function formatAttachmentDisplayForSubmit(
  attachments: readonly PromptAttachment[],
  typedValue: string,
): string {
  if (attachments.length === 0) return typedValue.trim();
  const names = attachments.map((attachment) => (
    attachment.kind === 'pasted-text' ? attachment.name : attachment.path
  ));
  const block = [attachmentHeading(attachments.length), ...names].join('\n');
  const trimmed = typedValue.trim();
  return trimmed ? `${block}\n\n${trimmed}` : block;
}

/** Formats private attachment bodies for the destination that owns them. */
export function formatAttachmentsForSubmit(
  attachments: readonly PromptAttachment[],
  typedValue: string,
): string {
  const block = attachmentsBlock(attachments);
  const trimmed = typedValue.trim();
  if (!block) return trimmed;
  if (!trimmed) return block;
  return `${block}\n\n${trimmed}`;
}

/** Parses a stored attachment display back into cards and human prompt text. */
export function parseMessageAttachments(
  textContent: string | null | undefined,
): ParsedMessageAttachments {
  if (!textContent) return { hasAttachments: false, attachments: [], cleanPrompt: '' };
  const match = textContent.match(ATTACHMENT_HEADING_PATTERN);
  if (!match) return { hasAttachments: false, attachments: [], cleanPrompt: textContent };

  const afterHeading = textContent.slice(match[0].length);
  const separatorIndex = afterHeading.search(/\r?\n\r?\n/);
  const rawAttachmentsBlock = separatorIndex === -1 ? afterHeading : afterHeading.slice(0, separatorIndex);
  const cleanPrompt = separatorIndex === -1 ? '' : afterHeading.slice(separatorIndex).trim();
  const lines = rawAttachmentsBlock
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0) return { hasAttachments: false, attachments: [], cleanPrompt: textContent };
  return { hasAttachments: true, attachments: lines.map(parseAttachmentLine), cleanPrompt };
}

function parseAttachmentLine(line: string): ParsedAttachment {
  if (line === PASTED_TEXT_ATTACHMENT_NAME) {
    return { raw: line, name: PASTED_TEXT_ATTACHMENT_NAME, isPastedText: true };
  }
  return {
    raw: line,
    name: attachmentNameFromPath(line) || line,
    path: line,
    isPastedText: false,
  };
}
