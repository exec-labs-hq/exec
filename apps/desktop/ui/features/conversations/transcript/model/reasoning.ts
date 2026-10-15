import type { HarnessLedgerItem } from '../../../../entities/harness/model/ledger.js';

/**
 * Semantic type of a coding agent's saved reasoning ("thinking"). The Harness Host contract value,
 * stored on an `activity` ledger item whose blocks hold the reasoning text.
 */
const REASONING_SEMANTIC_TYPE = 'assistant.reasoning';

interface ItemPayload {
  itemId?: unknown;
  semanticType?: unknown;
}

/** Parsed once per item: this runs for every activity item on each transcript and tail update. */
const payloads = new WeakMap<HarnessLedgerItem, ItemPayload | null>();

function payloadOf(item: HarnessLedgerItem): ItemPayload | null {
  if (item.kind !== 'activity' || !item.payloadJson) return null;
  const known = payloads.get(item);
  if (known !== undefined) return known;
  let parsed: ItemPayload | null;
  try {
    parsed = JSON.parse(item.payloadJson) as ItemPayload;
  } catch {
    parsed = null;
  }
  payloads.set(item, parsed);
  return parsed;
}

/** Whether a ledger item is saved reasoning. Reasoning is never tool activity or answer text. */
export function isReasoningItem(item: HarnessLedgerItem): boolean {
  return payloadOf(item)?.semanticType === REASONING_SEMANTIC_TYPE;
}

/** The reasoning text of a saved item, empty while the agent has only reserved its place. */
export function reasoningText(item: HarnessLedgerItem): string {
  return item.contentBlocks
    .map((block) => (block.storage.kind === 'inline_text' ? block.storage.text : ''))
    .join('');
}

/**
 * Native ids of saved reasoning that has text. A live reasoning tail with one of these ids is
 * superseded. A reserved, still empty item is not, or its own live text would vanish.
 */
export function savedReasoningItemIds(items: readonly HarnessLedgerItem[]): Set<string> {
  const ids = new Set<string>();
  for (const item of items) {
    const payload = payloadOf(item);
    if (
      payload?.semanticType === REASONING_SEMANTIC_TYPE
      && typeof payload.itemId === 'string'
      && reasoningText(item) !== ''
    ) ids.add(payload.itemId);
  }
  return ids;
}
