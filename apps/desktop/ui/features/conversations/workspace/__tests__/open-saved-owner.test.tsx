import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { useOpenSavedConversation } from '../useOpenSavedConversation.js';
const open = vi.hoisted(() => vi.fn());
vi.mock('../../../../platform/tauri/harness/conversations.js', () => ({ openHarnessConversation: open }));
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); vi.resetAllMocks(); });

for (const cached of [false, true]) test(`a saved chat owned by another worktree is never revealed (cached=${cached})`, async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const root = createRoot(document.createElement('div'));
  cleanups.push(async () => { await act(async () => root.unmount()); });
  open.mockResolvedValue({ binding: { id: 'chat-b', threadId: 'worktree-b' } });
  const setWorkspaceTabs = vi.fn(), setRouteDirect = vi.fn(), setRestoredConversationSnapshots = vi.fn();
  let session!: ReturnType<typeof useOpenSavedConversation>;
  function Probe() {
    session = useOpenSavedConversation({
      activeThread: { id: 'worktree-a' }, activeThreadIdRef: { current: 'worktree-a' },
      setRepositoryFlowError: vi.fn(), setRestoredConversationSnapshots, setRouteDirect, setWorkspaceTabs,
      workspaceTabsRef: { current: { tabs: cached ? [{ id: 'chat-b', kind: 'chat', sessionId: 'chat-b' }] : [], activeId: null } },
      setWorkspaceSplit: vi.fn(), setActiveTaskConversationId: vi.fn(), warmManagedConversationWhenIdle: vi.fn(),
    } as never); return null;
  }
  await act(async () => root.render(<Probe />));
  expect(await session.openSavedConversation({ conversationId: 'chat-b' })).toBe(false);
  expect(open).toHaveBeenCalledWith('chat-b');
  expect(setWorkspaceTabs).not.toHaveBeenCalled();
  expect(setRestoredConversationSnapshots).not.toHaveBeenCalled();
  expect(setRouteDirect).not.toHaveBeenCalled();
});
