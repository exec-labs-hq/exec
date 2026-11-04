import { expect, test, vi } from 'vitest';

vi.mock('../../../../../features/tasks/public.js', () => ({ LiveTaskChat: () => null }));
import { useLiveTaskChatRenderer } from '../useLiveTaskChatRenderer.js';

test('Steer and Try again prefill through the draft request without replacing an unsent draft', () => {
  const post = vi.fn();
  const focus = vi.fn();
  const render = useLiveTaskChatRenderer({
    conversation: { activeTask: { purpose: 'personal' }, postComposerDraftRequest: post, setWorkspaceComposerFocusRequest: focus,
      composerClearance: { height: 0, gap: 0 } },
    root: { conversationResumeStates: {} }, review: {}, workspace: { activeThread: null },
  } as never);
  const element = render('chat-1') as { props: { onCompose: (text: string) => void } };
  element.props.onCompose('Try again: Comparison');
  expect(post).toHaveBeenCalledExactlyOnceWith({ targetTabId: 'chat-1', text: 'Try again: Comparison' });
  expect(post.mock.calls[0]![0]).not.toHaveProperty('replace');
  expect(focus).toHaveBeenCalledOnce();
});
