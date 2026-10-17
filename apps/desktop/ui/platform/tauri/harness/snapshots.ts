import type { HarnessConversationSnapshot } from '../../../entities/harness/model/conversation.js';
import type { HarnessContentBlockPage } from '../../../entities/harness/model/content.js';
import { invokeFinite } from '../client.js';
import { isBrowserPreview } from '../runtime.js';

const unavailable = <T>(message: string): Promise<T> => Promise.reject(new Error(message));

export const getHarnessConversationSnapshot = (
  conversationId: string,
  afterSequence?: number,
): Promise<HarnessConversationSnapshot> =>
  isBrowserPreview
    ? unavailable('Coding agents are unavailable in the browser preview.')
    : invokeFinite('harness_conversation_snapshot', {
      conversation_id: conversationId,
      ...(afterSequence === undefined ? {} : { after_sequence: afterSequence }),
    });

export const getHarnessConversationPageBefore = (
  conversationId: string,
  beforeSequence: number | null,
  limit = 200,
): Promise<HarnessConversationSnapshot> =>
  isBrowserPreview
    ? unavailable('Coding agents are unavailable in the browser preview.')
    : invokeFinite('harness_conversation_snapshot', {
      conversation_id: conversationId,
      // Native null/omitted cursors select forward history. A concrete safe-integer
      // ceiling selects the latest page and covers every sequence the UI can represent.
      before_sequence: beforeSequence ?? Number.MAX_SAFE_INTEGER,
      limit,
    });

export const getHarnessItemContentBlocks = (
  itemId: string,
  afterOrdinal: number,
  limit = 64,
): Promise<HarnessContentBlockPage> =>
  isBrowserPreview
    ? unavailable('Saved content is unavailable in the browser preview.')
    : invokeFinite('harness_item_content_blocks', {
      item_id: itemId,
      after_ordinal: afterOrdinal,
      limit,
    });
