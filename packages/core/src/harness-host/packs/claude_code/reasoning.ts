import type { ReasoningDeltaEvent } from '../../protocol.js';

/**
 * Stable identity for Claude thinking, shared by its live deltas and its saved item.
 *
 * Every `stream_event` carries a fresh random uuid, so it cannot name a block. A block is named
 * by its API message id and content index instead: `message_start` gives the id and each delta
 * gives the index. Claude Code then delivers one `assistant` message per content block, in order,
 * all sharing the API message id, so a saved block's index is the number of blocks already
 * delivered for that id plus its position.
 *
 * A sub-agent streams beside its parent, so both maps are keyed per stream and bounded.
 */
export interface ClaudeReasoningTracker {
  /** The API message streaming now, per stream (`parent_tool_use_id`, or '' for the agent). */
  readonly streaming: Map<string, string>;
  /** Content blocks already delivered, per API message id. */
  readonly delivered: Map<string, number>;
}

/** Concurrent messages a session can interleave; far above real fan-out, and bounded. */
const MAX_TRACKED = 64;

export function newClaudeReasoningTracker(): ClaudeReasoningTracker {
  return { streaming: new Map(), delivered: new Map() };
}

/** Set one entry, dropping the oldest when full. Map order is insertion order. */
function remember<K, V>(map: Map<K, V>, key: K, value: V): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > MAX_TRACKED) map.delete(map.keys().next().value as K);
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;

/**
 * Follow one raw stream event. Returns live reasoning for a thinking delta, null otherwise, and
 * whether the event was reasoning bookkeeping that needs no other handling.
 */
export function claudeStreamReasoning(
  tracker: ClaudeReasoningTracker,
  stream: string,
  event: Record<string, unknown>,
): { delta: ReasoningDeltaEvent | null; handled: boolean } {
  if (event.type === 'message_start') {
    const id = asRecord(event.message)?.id;
    if (typeof id === 'string' && id !== '') remember(tracker.streaming, stream, id);
    else tracker.streaming.delete(stream);
    return { delta: null, handled: true };
  }
  const delta = asRecord(event.delta);
  if (event.type !== 'content_block_delta' || delta?.type !== 'thinking_delta') {
    return { delta: null, handled: false };
  }
  const messageId = tracker.streaming.get(stream);
  if (
    messageId === undefined
    || typeof event.index !== 'number'
    || typeof delta.thinking !== 'string'
    || delta.thinking === ''
  ) {
    return { delta: null, handled: true };
  }
  return {
    delta: { kind: 'reasoning_delta', itemId: `${messageId}:${event.index}`, text: delta.thinking },
    handled: true,
  };
}

/**
 * The thinking blocks of one assistant message, with the ids their live deltas used. Counts every
 * block, thinking or not, so later blocks of the same API message keep their indices.
 * Redacted thinking is encrypted and has no text to show.
 */
export function claudeReasoningBlocks(
  tracker: ClaudeReasoningTracker,
  messageId: string | null,
  content: readonly unknown[],
): Array<{ itemId: string; text: string }> {
  if (messageId === null) return [];
  const base = tracker.delivered.get(messageId) ?? 0;
  remember(tracker.delivered, messageId, base + content.length);
  return content.flatMap((value, position) => {
    const block = asRecord(value);
    if (block?.type !== 'thinking' || typeof block.thinking !== 'string') return [];
    return [{ itemId: `${messageId}:${base + position}`, text: block.thinking }];
  });
}
