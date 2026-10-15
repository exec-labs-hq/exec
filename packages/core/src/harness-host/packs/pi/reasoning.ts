import type { ReasoningDeltaEvent } from '../../protocol.js';
import type { PiAssistantMessageEvent } from './protocol.js';

/**
 * Pi thinking, named `${messageId}:${contentIndex}` both live and saved.
 *
 * Shapes are pi-ai's `AssistantMessageEvent` (`thinking_delta` with `contentIndex` and `delta`)
 * and `ThinkingContent` (`thinking`, and `redacted` when only an encrypted payload remains).
 * The message id is the one `message_start` opened, so the saved item retires its live text.
 */
export function piReasoningDelta(
  messageId: string | null,
  update: PiAssistantMessageEvent | null,
): ReasoningDeltaEvent | null {
  if (
    messageId === null
    || update?.type !== 'thinking_delta'
    || typeof update.contentIndex !== 'number'
    || typeof update.delta !== 'string'
    || update.delta === ''
  ) return null;
  return { kind: 'reasoning_delta', itemId: `${messageId}:${update.contentIndex}`, text: update.delta };
}

/** The thinking parts of a completed assistant message that have text to show. */
export function piReasoningParts(
  messageId: string,
  content: unknown,
): Array<{ itemId: string; text: string }> {
  if (!Array.isArray(content)) return [];
  return content.flatMap((value, index) => {
    const part = value !== null && typeof value === 'object' ? value as Record<string, unknown> : null;
    if (part?.type !== 'thinking' || part.redacted === true || typeof part.thinking !== 'string') return [];
    return [{ itemId: `${messageId}:${index}`, text: part.thinking }];
  });
}
