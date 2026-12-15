import type { HarnessEventEnvelope } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import type { HarnessLedgerItem, HarnessLedgerTurn } from '../../../../entities/harness/model/ledger.js';
import { savedReasoningItemIds } from './reasoning.js';

export interface TurnDeltaTail {
  conversationId: string;
  execTurnId: string;
  itemId: string;
  /** Live reasoning ("thinking") rather than answer text; absent for answer text. */
  reasoning?: true;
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

export function newestAssistantSequence(items: readonly HarnessLedgerItem[], execTurnId: string): number {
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
  /** Live reasoning rather than answer text; absent for answer text. */
  reasoning?: true;
  text: string;
}

/** One live text fragment, answer or reasoning, from a harness event. */
export function eventDeltaFragment(event: HarnessEventEnvelope): DeltaFragment | null {
  const delta = event.event;
  if ((delta.kind !== 'message_delta' && delta.kind !== 'reasoning_delta') || !event.execTurnId) return null;
  return {
    execTurnId: event.execTurnId,
    itemId: delta.itemId,
    ...(delta.kind === 'reasoning_delta' ? { reasoning: true as const } : {}),
    text: delta.text,
  };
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
        && tail.itemId === fragment.itemId
        && tail.reasoning === fragment.reasoning,
    );
    if (index >= 0) {
      next[index] = appendTurnDeltaTail(next[index]!, fragment.text);
      continue;
    }
    next.push(createTurnDeltaTail({
      conversationId,
      execTurnId: fragment.execTurnId,
      itemId: fragment.itemId,
      ...(fragment.reasoning ? { reasoning: true as const } : {}),
      baselineAssistantSequence: baselineFor(fragment),
      text: fragment.text,
    }));
    if (next.length > MAX_VISIBLE_DELTA_TAILS) next = next.slice(-MAX_VISIBLE_DELTA_TAILS);
  }
  return next;
}

const EMPTY_ITEM_IDS: ReadonlySet<string> = new Set<string>();
const assistantIdByItem = new WeakMap<HarnessLedgerItem, string | null>();
const assistantIdsByItems = new WeakMap<readonly HarnessLedgerItem[], ReadonlySet<string>>();
const reasoningIdsByItems = new WeakMap<readonly HarnessLedgerItem[], ReadonlySet<string>>();
const settledTurnIdsByTurns = new WeakMap<readonly HarnessLedgerTurn[], ReadonlySet<string>>();

function assistantItemIdOf(item: HarnessLedgerItem): string | null {
  if (item.kind !== 'assistant_message' || !item.payloadJson) return null;
  const cached = assistantIdByItem.get(item);
  if (cached !== undefined) return cached;
  let resolved: string | null;
  try {
    const payload = JSON.parse(item.payloadJson) as { itemId?: unknown };
    resolved = typeof payload.itemId === 'string' && payload.itemId !== '' ? payload.itemId : null;
  } catch {
    // Sequence fallback retires older items when payload JSON is absent or malformed.
    resolved = null;
  }
  assistantIdByItem.set(item, resolved);
  return resolved;
}

/**
 * One key for an assistant reply in both forms, live tail and settled item, so the interactive views in it keep
 * what the person changed when the turn settles. The turn is unique across conversations; the vendor item id is not.
 */
const MESSAGE_KEY_SEP = ':';

export const assistantMessageKey = (item: HarnessLedgerItem): string | undefined => (
  item.turnId ? `${item.turnId}${MESSAGE_KEY_SEP}${assistantItemIdOf(item) ?? item.id}` : undefined
);

export const liveTailMessageKey = (tail: Pick<TurnDeltaTail, 'execTurnId' | 'itemId'>): string => (
  `${tail.execTurnId}${MESSAGE_KEY_SEP}${tail.itemId}`
);

/** Reads the authoring turn id from a key built by `assistantMessageKey` or `liveTailMessageKey` (and any `#view/path` suffix). */
export function turnIdOfMessageKey(key: string | null | undefined): string | null {
  if (!key) return null;
  const at = key.indexOf(MESSAGE_KEY_SEP);
  return at > 0 ? key.slice(0, at) : null;
}

export function savedAssistantItemIds(items: readonly HarnessLedgerItem[]): ReadonlySet<string> {
  const cached = assistantIdsByItems.get(items);
  if (cached !== undefined) return cached;
  const ids = new Set<string>();
  for (const item of items) {
    const id = assistantItemIdOf(item);
    if (id !== null) ids.add(id);
  }
  assistantIdsByItems.set(items, ids);
  return ids;
}

function cachedSavedReasoningItemIds(items: readonly HarnessLedgerItem[]): ReadonlySet<string> {
  const cached = reasoningIdsByItems.get(items);
  if (cached !== undefined) return cached;
  const ids = savedReasoningItemIds(items);
  reasoningIdsByItems.set(items, ids);
  return ids;
}

function settledTurnIds(turns: readonly HarnessLedgerTurn[]): ReadonlySet<string> {
  if (turns.length === 0) return EMPTY_ITEM_IDS;
  const cached = settledTurnIdsByTurns.get(turns);
  if (cached !== undefined) return cached;
  const ids = new Set<string>();
  for (const turn of turns) {
    if (turn.terminalState !== null) ids.add(turn.id);
  }
  settledTurnIdsByTurns.set(turns, ids);
  return ids;
}

export function visibleDeltaTails(
  tails: readonly TurnDeltaTail[],
  items: readonly HarnessLedgerItem[],
  conversationId: string,
  turns: readonly HarnessLedgerTurn[] = [],
): TurnDeltaTail[] {
  const saved = savedAssistantItemIds(items);
  const settled = settledTurnIds(turns);
  // Only needed while reasoning is live, and memoized per items array reference.
  const reasoned = tails.some((tail) => tail.reasoning)
    ? cachedSavedReasoningItemIds(items)
    : EMPTY_ITEM_IDS;
  return tails.filter((tail) => {
    if (tail.conversationId !== conversationId) return false;
    if (settled.has(tail.execTurnId)) return false;
    // Live reasoning ends when its own saved text arrives, or once the turn's answer is saved.
    if (tail.reasoning) {
      return !reasoned.has(tail.itemId)
        && newestAssistantSequence(items, tail.execTurnId) <= tail.baselineAssistantSequence;
    }
    if (saved.has(tail.itemId)) return false;
    if (saved.size > 0) return true;
    return newestAssistantSequence(items, tail.execTurnId) <= tail.baselineAssistantSequence;
  });
}
