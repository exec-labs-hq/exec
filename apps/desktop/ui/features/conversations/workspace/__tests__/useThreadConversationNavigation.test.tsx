import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { useThreadConversationNavigation } from '../useThreadConversationNavigation.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });

function mount() {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const root = createRoot(document.createElement('div'));
  cleanups.push(async () => { await act(async () => root.unmount()); });
  const navigate = vi.fn();
  const openSavedConversation = vi.fn(async () => true);
  const pendingThreadConversationRef = { current: null };
  let open!: (threadId: string, conversationId: string) => void;
  const render = async (activeThreadId: string | null, activeThreadReady: boolean): Promise<void> => {
    function Probe() {
      open = useThreadConversationNavigation({
        activeThreadId, activeThreadReady, activeThreadIdRef: { current: activeThreadId },
        navigate, openSavedConversation, pendingThreadConversationRef,
      }).openThreadConversation;
      return null;
    }
    await act(async () => root.render(<Probe />));
  };
  return { render, navigate, openSavedConversation, open: (t: string, c: string) => act(async () => open(t, c)) };
}

test('a chat for a new worktree opens only once that worktree has loaded, never lost in between', async () => {
  const view = mount();
  await view.render(null, false);
  await view.open('run-thread', 'run-chat');
  expect(view.navigate).toHaveBeenCalledWith('thread:run-thread');

  // The worktree becomes active before the workspace list contains it, as when a Loop run starts.
  await view.render('run-thread', false);
  expect(view.openSavedConversation).not.toHaveBeenCalled();

  await view.render('run-thread', true);
  expect(view.openSavedConversation).toHaveBeenCalledTimes(1);
  expect(view.openSavedConversation).toHaveBeenCalledWith({ conversationId: 'run-chat' });

  await view.render('run-thread', true);
  expect(view.openSavedConversation).toHaveBeenCalledTimes(1);
});

test('a chat in the worktree that is already open and loaded opens immediately', async () => {
  const view = mount();
  await view.render('wt', true);
  await view.open('wt', 'chat-1');
  expect(view.openSavedConversation).toHaveBeenCalledWith({ conversationId: 'chat-1' });
  expect(view.navigate).not.toHaveBeenCalled();
});
