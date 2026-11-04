import type { HarnessLedgerItem } from '../../../entities/harness/model/ledger.js';

/** Item ids the ledger already knows to be something other than assistant text. */
function foreignItemIds(items: readonly HarnessLedgerItem[]): Set<string> {
  const ids = new Set<string>();
  for (const item of items) {
    if (item.kind === 'assistant_message') continue;
    ids.add(item.id);
    if (!item.payloadJson) continue;
    try {
      const itemId = (JSON.parse(item.payloadJson) as { itemId?: unknown }).itemId;
      if (typeof itemId === 'string') ids.add(itemId);
    } catch { /* unreadable payloads claim nothing */ }
  }
  return ids;
}

/** The fields a tail must positively carry to be considered answer text. */
interface AnswerTail { conversationId: string; execTurnId: string; itemId: string; text: string }

/**
 * Core's contract is that `message_delta` is incremental assistant text and
 * `reasoning_delta` is a separate event, but a renderer tail carries no wire
 * kind beyond an optional `reasoning` flag. So provenance is fail-closed here:
 * a tail is shown only when it positively belongs to this conversation and a
 * turn, has no `reasoning` key at all (not merely a falsy one), and its item id
 * is not already recorded in the ledger as a tool row, activity or injection.
 */
export function personalLiveTails<T extends AnswerTail>(
  tails: readonly T[], items: readonly HarnessLedgerItem[], conversationId: string,
): T[] {
  const foreign = foreignItemIds(items);
  return tails.filter((tail) => tail.conversationId === conversationId
    && typeof tail.execTurnId === 'string' && tail.execTurnId !== ''
    && typeof tail.itemId === 'string' && tail.itemId !== ''
    && typeof tail.text === 'string' && tail.text !== ''
    && !('reasoning' in tail) && !foreign.has(tail.itemId));
}
