import { expect, test, vi } from 'vitest';
import { usePromptDestination, type UsePromptDestinationOptions } from '../usePromptDestination.js';
import { openPromptDocuments, resolvePromptDocument } from '../../model/prompt-destination.js';
import { resolveWorkspaceComposerOwner } from '../../workspace/model/workspace-composer-layout.js';
import type { MarkdownWorkspaceTab } from '../../../../../entities/workspace-tab/model/types.js';
import type { WorkspaceTab } from '../../../../../entities/workspace-tab/model/state.js';

const doc: MarkdownWorkspaceTab = {
  id: 'doc', kind: 'markdown', title: 'Essay.md', path: null,
  threadId: 'thread', content: '', savedContent: '', metadata: null,
};

test('aiming at an off-screen document keeps the current chat visible and pins its file destination', () => {
  const chat = { id: 'chat', kind: 'chat' as const, title: 'Chat', threadId: 'thread', sessionId: 'session', harnessId: 'codex', selectedModelId: 'gpt-6.1-sol' };
  const activate = vi.fn();
  const pin = vi.fn();
  const options = {
    activeThreadId: 'thread', composerOwnerTab: chat, untitledConversationTitle: 'New chat',
    hasMultipleConversations: false, openDocuments: [doc], selectedDocumentTabId: null,
    releaseCanvasPin: vi.fn(),
    visibleDocuments: [], centreWorkspaceTabs: [chat], workspaceTabs: [chat, doc], pinnedTerminalTabId: null,
    setPinnedDocumentTabId: pin, setPinnedTerminalTabId: vi.fn(),
    openSavedConversation: vi.fn(), createConversation: vi.fn(),
    tabNavigation: { activateWorkspaceTab: activate },
  } as unknown as UsePromptDestinationOptions;
  const destination = usePromptDestination(options)!;
  destination.onSelectDocument('doc');
  expect(pin).toHaveBeenCalledWith('doc');
  expect(activate).not.toHaveBeenCalled();
  const target = resolvePromptDocument({ pinnedTabId: 'doc', documents: openPromptDocuments([chat, doc], 'thread'), focusedTab: chat });
  expect(target).toBe(doc);
  expect(resolveWorkspaceComposerOwner<WorkspaceTab>([chat], chat, target)).toBe(chat);
  expect(resolvePromptDocument({ pinnedTabId: 'doc', documents: openPromptDocuments([chat, doc], 'another-thread'), focusedTab: chat })).toBeNull();
  destination.onSelectConversation();
  expect(pin).toHaveBeenLastCalledWith(null);
});
