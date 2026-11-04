import { expect, test, vi } from 'vitest';

vi.mock('../../../../../features/tasks/public.js', () => ({ TaskPage: () => null, createPersonalResourceResolver: (_client: unknown, getter: () => string | null) => ({ getter }), createPersonalResourceInventory: () => ({}) }));
import { useLiveTaskChatRenderer } from '../useLiveTaskChatRenderer.js';

test('Steer and Try again prefill through the draft request without replacing an unsent draft', () => {
  const post = vi.fn();
  const focus = vi.fn();
  const render = useLiveTaskChatRenderer({
    conversation: { activeTask: { purpose: 'personal' }, postComposerDraftRequest: post, setWorkspaceComposerFocusRequest: focus,
      composerClearance: { height: 0, gap: 0 } },
    root: { conversationResumeStates: {}, currentUser: { id: 'u' } }, review: {}, workspace: { activeThread: null },
    shell: {}, workspaceCommands: {}, onTaskPanelPresentation: vi.fn(),
  } as never);
  const element = render('chat-1') as { props: { onCompose: (text: string) => void } };
  element.props.onCompose('Try again: Comparison');
  expect(post).toHaveBeenCalledExactlyOnceWith({ targetTabId: 'chat-1', text: 'Try again: Comparison' });
  expect(post.mock.calls[0]![0]).not.toHaveProperty('replace');
  expect(focus).toHaveBeenCalledOnce();
});

const getterFor = (conversation: Record<string, unknown>, chat = 'chat-1') => {
  const render = useLiveTaskChatRenderer({
    // The same object, so the getter is proven to read the live conversation.
    conversation: Object.assign(conversation, { postComposerDraftRequest: vi.fn(), setWorkspaceComposerFocusRequest: vi.fn(), composerClearance: { height: 0, gap: 0 } }),
    root: { conversationResumeStates: {}, currentUser: { id: 'u' } }, review: {}, workspace: { activeThread: null },
    shell: {}, workspaceCommands: {}, onTaskPanelPresentation: vi.fn(), askAbout: {},
  } as never);
  return (render(chat) as unknown as { props: { resolver: { getter: () => string | null } } }).props.resolver.getter;
};

test('the task thread is this chat\'s own: the matching snapshot, else the matching task scope, never another chat or the chat id', () => {
  const task = (conversationId: string, scopeId: string) => ({ purpose: 'personal', conversationId, scopeId });
  const snapshot = (id: string, threadId: string) => ({ binding: { id, threadId } });
  // Known task, snapshot not loaded yet: the scope is the thread, so the resolver is not stuck unavailable.
  expect(getterFor({ activeTask: task('chat-1', 'thread-A'), activeTaskSnapshot: undefined })()).toBe('thread-A');
  // A loaded snapshot of this chat wins.
  expect(getterFor({ activeTask: task('chat-1', 'thread-A'), activeTaskSnapshot: snapshot('chat-1', 'thread-S') })()).toBe('thread-S');
  // A snapshot of another chat is ignored.
  expect(getterFor({ activeTask: task('chat-1', 'thread-A'), activeTaskSnapshot: snapshot('chat-2', 'thread-B') })()).toBe('thread-A');
  // Another chat's task or an empty scope yields nothing: no thread is invented from the chat id.
  expect(getterFor({ activeTask: task('chat-2', 'thread-B'), activeTaskSnapshot: undefined })()).toBeNull();
  expect(getterFor({ activeTask: task('chat-1', ''), activeTaskSnapshot: undefined })()).toBeNull();
  expect(getterFor({ activeTask: null, activeTaskSnapshot: undefined })()).toBeNull();
});

test('the getter follows the live conversation, so a snapshot that arrives later is used', () => {
  const conversation: Record<string, unknown> = { activeTask: { purpose: 'personal', conversationId: 'chat-1', scopeId: '' }, activeTaskSnapshot: undefined };
  const getter = getterFor(conversation);
  expect(getter()).toBeNull();
  conversation.activeTaskSnapshot = { binding: { id: 'chat-1', threadId: 'thread-S' } };
  expect(getter()).toBe('thread-S');
});

test('an explicit viewer open hides both rails through the Projects workspace API and Ask about this is not wired', () => {
  const rails = vi.fn();
  const render = useLiveTaskChatRenderer({
    conversation: { activeTask: { purpose: 'personal' }, postComposerDraftRequest: vi.fn(), setWorkspaceComposerFocusRequest: vi.fn(), composerClearance: { height: 0, gap: 0 } },
    root: { conversationResumeStates: {}, currentUser: { id: 'u' } }, review: {}, workspace: { activeThread: null, setWorkspaceRailVisibility: rails },
    shell: {}, workspaceCommands: {}, onTaskPanelPresentation: vi.fn(),
  } as never);
  const props = (render('chat-1') as unknown as { props: { onViewerOpened: () => void; onAskAbout?: unknown } }).props;
  expect(rails).not.toHaveBeenCalled();
  props.onViewerOpened();
  expect(rails).toHaveBeenCalledExactlyOnceWith({ sidebarOpen: false, filesPanelOpen: false });
  expect(props.onAskAbout).toBeUndefined();
});
