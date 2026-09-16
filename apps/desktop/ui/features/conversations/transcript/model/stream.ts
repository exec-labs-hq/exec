import type {
  HarnessEventEnvelope,
  MessageDeltaEvent,
} from '../../../../../../../packages/core/src/harness-host/protocol.js';
import type { HarnessLedgerItem } from '../../../../entities/harness/model/ledger.js';

export interface TurnDeltaTail {
  conversationId: string;
  execTurnId: string;
  itemId: string;
  baselineAssistantSequence: number;
  text: string;
  bytes: number;
}

export const MAX_DELTA_TAIL_BYTES = 256 * 1024;
export const MAX_VISIBLE_DELTA_TAILS = 8;

export function appendTurnDeltaTail(tail: TurnDeltaTail, delta: string): TurnDeltaTail {
  const encoder = new TextEncoder();
  const addedBytes = encoder.encode(delta).byteLength;
  const combined = `${tail.text}${delta}`;
  const bytes = tail.bytes + addedBytes;
  if (bytes <= MAX_DELTA_TAIL_BYTES) return { ...tail, text: combined, bytes };

  const encoded = encoder.encode(combined);
  let start = encoded.byteLength - MAX_DELTA_TAIL_BYTES;
  while (start < encoded.byteLength && (encoded[start]! & 0b1100_0000) === 0b1000_0000) start += 1;
  const trimmed = new TextDecoder().decode(encoded.subarray(start));
  return { ...tail, text: trimmed, bytes: encoded.byteLength - start };
}

export function newestAssistantSequence(items: HarnessLedgerItem[], execTurnId: string): number {
  return items.reduce(
    (latest, item) => item.turnId === execTurnId && item.kind === 'assistant_message'
      ? Math.max(latest, item.sequence)
      : latest,
    0,
  );
}

export function createTurnDeltaTail(input: Omit<TurnDeltaTail, 'bytes'>): TurnDeltaTail {
  return { ...input, bytes: new TextEncoder().encode(input.text).byteLength };
}

export interface DeltaFragment {
  execTurnId: string;
  itemId: string;
  text: string;
}

export function eventMessageDelta(event: HarnessEventEnvelope): DeltaFragment | null {
  if (event.event.kind !== 'message_delta' || !event.execTurnId) return null;
  const delta = event.event as MessageDeltaEvent;
  return { execTurnId: event.execTurnId, itemId: delta.itemId, text: delta.text };
}

export function applyDeltaFragments(
  tails: readonly TurnDeltaTail[],
  conversationId: string,
  fragments: readonly DeltaFragment[],
  baselineFor: (fragment: DeltaFragment) => number,
): TurnDeltaTail[] {
  let next = [...tails];
  for (const fragment of fragments) {
    const index = next.findIndex(
      (tail) => tail.conversationId === conversationId
        && tail.execTurnId === fragment.execTurnId
        && tail.itemId === fragment.itemId,
    );
    if (index >= 0) {
      next[index] = appendTurnDeltaTail(next[index]!, fragment.text);
      continue;
    }
    next.push(createTurnDeltaTail({
      conversationId,
      execTurnId: fragment.execTurnId,
      itemId: fragment.itemId,
      baselineAssistantSequence: baselineFor(fragment),
      text: fragment.text,
    }));
    if (next.length > MAX_VISIBLE_DELTA_TAILS) next = next.slice(-MAX_VISIBLE_DELTA_TAILS);
  }
  return next;
}

export function savedAssistantItemIds(items: HarnessLedgerItem[]): Set<string> {
  const ids = new Set<string>();
  for (const item of items) {
    if (item.kind !== 'assistant_message' || !item.payloadJson) continue;
    try {
      const payload = JSON.parse(item.payloadJson) as { itemId?: unknown };
      if (typeof payload.itemId === 'string' && payload.itemId !== '') ids.add(payload.itemId);
    } catch {
      // The sequence rule below still retires history before item ids existed.
    }
  }
  return ids;
}

export function visibleDeltaTails(
  tails: readonly TurnDeltaTail[],
  items: HarnessLedgerItem[],
  conversationId: string,
): TurnDeltaTail[] {
  const saved = savedAssistantItemIds(items);
  return tails.filter((tail) => {
    if (tail.conversationId !== conversationId) return false;
    if (saved.has(tail.itemId)) return false;
    if (saved.size > 0) return true;
    return newestAssistantSequence(items, tail.execTurnId) <= tail.baselineAssistantSequence;
  });
}
