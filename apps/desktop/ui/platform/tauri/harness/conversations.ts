import {
  CONVERSATION_PAGE_SIZE,
  type ConversationListItem,
  type ConversationListPage,
  type HarnessConversationBinding,
  type HarnessConversationSnapshot,
} from '../../../entities/harness/model/conversation.js';
import { invokeFinite } from '../client.js';
import { isBrowserPreview } from '../runtime.js';

/** Browser-only fixture for reviewing saved-conversation density and paging. */
const mockConversationPage = (cursor: string | null, limit: number): ConversationListPage => {
  const hour = 3_600;
  const nowSeconds = Math.floor(Date.now() / 1000);
  const seeds: Array<Partial<ConversationListItem> & { title: string }> = [
    { title: 'Fix request admission', agentDisplayName: 'Pi', modelDisplayName: 'Claude Sonnet', activity: 'working', isActive: true },
    { title: 'Voice isolation review', agentDisplayName: 'Codex', modelDisplayName: 'GPT-5.6' },
    { title: 'SQLite recovery audit after the crash loop', agentDisplayName: 'Codex', modelDisplayName: null },
    { title: 'Preparing worktree migration', agentDisplayName: 'Claude Code', modelDisplayName: 'Opus', activity: 'preparing' },
    { title: 'Kimi transcript mismatch', agentDisplayName: null, modelDisplayName: null, activity: 'needs_attention' },
  ];
  const offset = cursor ? Number.parseInt(cursor.split(':')[1] ?? '0', 10) : 0;
  const items = Array.from({ length: Math.min(limit, 120 - offset) }, (_, index) => {
    const position = offset + index;
    const seed = seeds[position % seeds.length]!;
    return {
      conversationId: `mock-conversation-${position}`,
      title: position < seeds.length ? seed.title : `${seed.title} ${position}`,
      agentId: seed.agentDisplayName ? 'codex' : null,
      agentDisplayName: seed.agentDisplayName ?? null,
      modelId: seed.modelDisplayName ? 'mock-model' : null,
      modelDisplayName: seed.modelDisplayName ?? null,
      activity: seed.activity ?? 'idle',
      updatedAt: nowSeconds - position * 7 * hour,
      isActive: position === 0,
    } satisfies ConversationListItem;
  });
  const next = offset + items.length;
  return { items, nextCursor: next >= 120 ? null : `v1:${next}:mock` };
};

export const listHarnessConversationPage = (
  threadId: string,
  cursor: string | null,
  limit = CONVERSATION_PAGE_SIZE,
): Promise<ConversationListPage> =>
  isBrowserPreview
    ? Promise.resolve(mockConversationPage(cursor, limit))
    : invokeFinite<ConversationListPage>('harness_thread_conversation_page', {
      thread_id: threadId,
      cursor,
      limit,
    });

export const renameHarnessConversation = (conversationId: string, title: string): Promise<void> =>
  isBrowserPreview
    ? Promise.resolve()
    : invokeFinite('harness_conversation_rename', { conversation_id: conversationId, title });

/** Conversations backed by sessions admitted in the current Harness Host epoch. */
export const listCurrentHarnessConversations = (threadId: string): Promise<ConversationListItem[]> =>
  isBrowserPreview
    ? Promise.resolve(mockConversationPage(null, CONVERSATION_PAGE_SIZE).items.filter((item) => item.isActive))
    : invokeFinite<ConversationListItem[]>('harness_thread_current_conversations', { thread_id: threadId });

export const openHarnessConversation = (conversationId: string): Promise<HarnessConversationSnapshot> =>
  isBrowserPreview
    ? Promise.reject(new Error('Saved conversations are unavailable in the browser preview.'))
    : invokeFinite<HarnessConversationSnapshot>('harness_conversation_open', { conversation_id: conversationId });

export const restoreHarnessConversation = (threadId: string): Promise<HarnessConversationSnapshot | null> =>
  isBrowserPreview
    ? Promise.resolve(null)
    : invokeFinite<{ conversation: HarnessConversationSnapshot | null }>('harness_thread_restore', { thread_id: threadId })
      .then(({ conversation }) => conversation);

export const updateHarnessConversationEngine = (
  conversationId: string,
  harnessId: string,
  modelId: string | null,
): Promise<HarnessConversationBinding> =>
  isBrowserPreview
    ? Promise.reject(new Error('Changing coding agents is unavailable in the browser preview.'))
    : invokeFinite<HarnessConversationBinding>('harness_conversation_engine_update', {
      conversation_id: conversationId,
      harness_id: harnessId,
      model_id: modelId,
    });
