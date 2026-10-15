import type { HarnessEvent } from './protocol.js';
import { inlinePreparedBlocks, itemUpsert, prepareTextBlock } from './transcriptV2.js';

/**
 * Semantic type of a coding agent's own reasoning ("thinking").
 *
 * Shared by every pack and the renderer. Reasoning is shown apart from the answer and is never
 * assistant message text or tool activity. Its ledger kind is `activity`, which keeps it out of
 * data collection and memory ingest, both of which read message items only.
 */
export const REASONING_SEMANTIC_TYPE = 'assistant.reasoning';

export interface ReasoningItem {
  readonly canonicalKey: string;
  /** Must equal the `itemId` of the item's `reasoning_delta` events, which it supersedes. */
  readonly nativeItemId: string;
  readonly text: string;
  readonly parentCanonicalKey?: string;
  /** Restored from the vendor's own record after the live stream was lost. */
  readonly recovered?: boolean;
}

/**
 * One completed reasoning item as a durable upsert, or null when there is nothing to show.
 *
 * The text is one inline block. Past the inline bound it keeps its head and tail with a notice,
 * never an artifact: reasoning is context, not output a person opens.
 */
export function reasoningUpsert(item: ReasoningItem): HarnessEvent | null {
  const text = item.text.trim();
  if (text === '') return null;
  const prepared = prepareTextBlock('reasoning', REASONING_SEMANTIC_TYPE, text, 1);
  return itemUpsert({
    canonicalKey: item.canonicalKey,
    nativeItemId: item.nativeItemId,
    ...(item.parentCanonicalKey ? { parentCanonicalKey: item.parentCanonicalKey } : {}),
    revision: 1,
    semanticType: REASONING_SEMANTIC_TYPE,
    normalizedStatus: 'succeeded',
    blocks: inlinePreparedBlocks(item.canonicalKey, [prepared]),
    ...(item.recovered ? { recovered: true } : {}),
  });
}
