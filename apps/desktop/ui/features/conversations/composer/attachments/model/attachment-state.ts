import {
  LARGE_PASTE_CHARACTER_THRESHOLD,
  MAX_ATTACHMENTS,
  MAX_PATH_LENGTH,
  PASTED_TEXT_ATTACHMENT_NAME,
  type PromptAttachment,
  type PromptPastedTextAttachment,
  type PromptPathAttachment,
} from './contracts.js';

/** Returns the final path segment used as an attachment chip label. */
export function attachmentNameFromPath(path: string): string {
  const trimmed = path.trim();
  if (!trimmed) return trimmed;
  const withoutTrailing = trimmed.replace(/\/+$/, '');
  const segments = withoutTrailing.split(/[\\/]/);
  const last = segments[segments.length - 1];
  return last && last.length > 0 ? last : withoutTrailing;
}

export function normalizeAttachmentPath(path: string): string {
  return path.trim().replace(/\/+$/, '');
}

/** Whether a raw value is a safe file reference to represent as a chip. */
export function isAttachmentPath(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_PATH_LENGTH) return false;
  if (!trimmed.includes('/') && !trimmed.includes('\\')) return false;
  return trimmed !== '/' && trimmed !== '\\';
}

function createAttachmentId(): string {
  if (typeof crypto !== 'undefined' && typeof (crypto as { randomUUID?: () => string }).randomUUID === 'function') {
    return (crypto as { randomUUID: () => string }).randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export function createPromptAttachment(path: string): PromptPathAttachment | null {
  const normalized = normalizeAttachmentPath(path);
  if (!normalized || normalized.length > MAX_PATH_LENGTH || !isAttachmentPath(normalized)) return null;
  return {
    kind: 'path',
    id: createAttachmentId(),
    path: normalized,
    name: attachmentNameFromPath(normalized) || normalized,
  };
}

/** Creates the virtual attachment used for a large plain-text paste. */
export function createPastedTextAttachment(text: string): PromptPastedTextAttachment | null {
  if (!text.trim() || text.length <= LARGE_PASTE_CHARACTER_THRESHOLD) return null;
  return {
    kind: 'pasted-text',
    id: createAttachmentId(),
    name: PASTED_TEXT_ATTACHMENT_NAME,
    text,
  };
}

/** Merges paths in source order, deduping by normalized path and capping count. */
export function mergeAttachments(
  existing: readonly PromptAttachment[],
  nextPaths: readonly string[],
): PromptAttachment[] {
  if (nextPaths.length === 0) return [...existing];
  const seen = new Set(
    existing
      .filter((item): item is PromptPathAttachment => item.kind === 'path')
      .map((item) => item.path),
  );
  const result = [...existing];
  for (const raw of nextPaths) {
    if (result.length >= MAX_ATTACHMENTS) break;
    const attachment = createPromptAttachment(raw);
    if (!attachment || seen.has(attachment.path)) continue;
    seen.add(attachment.path);
    result.push(attachment);
  }
  return result;
}

/** Adds one virtual text attachment while preserving the shared attachment cap. */
export function mergePastedTextAttachment(
  existing: readonly PromptAttachment[],
  attachment: PromptPastedTextAttachment,
): PromptAttachment[] {
  if (existing.length >= MAX_ATTACHMENTS) return [...existing];
  return [...existing, attachment];
}

export function removeAttachment(
  attachments: readonly PromptAttachment[],
  id: string,
): PromptAttachment[] {
  return attachments.filter((item) => item.id !== id);
}

const MAX_TAIL = 16;
const MIN_TRUNCATE = 18;

/** Splits a long chip name while preserving its distinguishing tail. */
export function splitAttachmentName(name: string): { head: string; tail: string } {
  if (name.length <= MIN_TRUNCATE) return { head: name, tail: '' };
  for (let index = 0; index < name.length; index += 1) {
    if (name[index] !== ' ') continue;
    const tail = name.slice(index + 1);
    if (tail.length <= MAX_TAIL) return { head: name.slice(0, index + 1), tail };
  }
  return { head: name.slice(0, name.length - MAX_TAIL), tail: name.slice(-MAX_TAIL) };
}
