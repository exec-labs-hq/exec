import type { ReasoningDeltaEvent } from '../../protocol.js';
import {
  CODEX_EVENT,
  type CodexReasoningSummaryNotification,
  type CodexThreadItem,
} from './protocol.js';

/** The reasoning summary mode requested on every turn, so the model's own default cannot hide it. */
export const CODEX_REASONING_SUMMARY = 'auto';

/** Codex separates summary sections; the live and saved text both use one blank line. */
const SECTION_BREAK = '\n\n';

/**
 * Live reasoning for one Codex summary notification, or null when there is nothing to show.
 *
 * Only the summary streams. It is the reasoning Codex writes for people; raw reasoning is often
 * empty or withheld for hosted models, and mixing both would garble one item's text.
 */
export function codexReasoningDelta(
  method: string,
  params: Record<string, unknown>,
): ReasoningDeltaEvent | null {
  const notification = params as unknown as CodexReasoningSummaryNotification;
  if (typeof notification.itemId !== 'string') return null;
  if (method === CODEX_EVENT.reasoningSummaryTextDelta) {
    if (typeof notification.delta !== 'string' || notification.delta === '') return null;
    return { kind: 'reasoning_delta', itemId: notification.itemId, text: notification.delta };
  }
  // A later section starts on its own paragraph, exactly as the saved text joins them.
  if (method === CODEX_EVENT.reasoningSummaryPartAdded && typeof notification.summaryIndex === 'number' && notification.summaryIndex > 0) {
    return { kind: 'reasoning_delta', itemId: notification.itemId, text: SECTION_BREAK };
  }
  return null;
}

/** The saved text of a completed `reasoning` item: its summary, else its raw reasoning. */
export function codexReasoningText(item: CodexThreadItem): string {
  const sections = (parts: unknown): string[] => Array.isArray(parts)
    ? parts.filter((part): part is string => typeof part === 'string' && part.trim() !== '')
    : [];
  const summary = sections(item.summary);
  return (summary.length > 0 ? summary : sections(item.content)).join(SECTION_BREAK);
}
