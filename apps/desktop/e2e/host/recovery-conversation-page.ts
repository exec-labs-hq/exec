import type { HarnessConversationSnapshot } from '../../ui/entities/harness/model/conversation.js';

/** Native open/restore uses the latest 1000 ledger items, not the entire history. */
export function recoveryConversationTail(source: HarnessConversationSnapshot): HarnessConversationSnapshot {
  return select(source, [...source.items].sort(bySequence).slice(-1000));
}

/** Mirrors operations/transcript.rs and store/ledger/timeline_rows.rs pagination. */
export function recoveryConversationPage(
  source: HarnessConversationSnapshot,
  args: Record<string, unknown>,
): HarnessConversationSnapshot {
  const before = typeof args.before_sequence === 'number' ? args.before_sequence : null;
  const after = typeof args.after_sequence === 'number' ? args.after_sequence : null;
  if (before !== null && after !== null) throw { code: 'invalid_page', message: 'This conversation page could not be loaded.', retryable: false };
  const limit = Math.max(1, Math.min(1000, typeof args.limit === 'number' ? args.limit : 1000));
  const sorted = [...source.items].sort(bySequence);
  const items = before !== null
    ? sorted.filter((item) => item.sequence < before).slice(-Math.min(500, limit))
    : sorted.filter((item) => item.sequence > Math.max(0, after ?? 0)).slice(0, limit);
  return select(source, items);
}

function bySequence(left: { sequence: number }, right: { sequence: number }): number {
  return left.sequence - right.sequence;
}

function select(
  source: HarnessConversationSnapshot,
  items: HarnessConversationSnapshot['items'],
): HarnessConversationSnapshot {
  const owners = new Set(items.map((item) => item.turnId));
  return {
    ...source,
    items,
    turns: source.turns.filter((turn) => owners.has(turn.id)),
  };
}
