import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { WorkspaceTab } from '../../../../entities/workspace-tab/model/state.js';
import type { Thread } from '../../../../entities/workspace/model/workspace.js';
import { useVoiceConversationBinding } from '../useVoiceConversationBinding.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const voice = vi.hoisted(() => ({ bind: vi.fn(async () => undefined), release: vi.fn(async () => undefined) }));
vi.mock('../../../../platform/tauri/voice.js', () => ({
  bindVoiceConversation: voice.bind, releaseVoiceInput: voice.release,
}));

const thread = { id: 't1' } as Thread;
const chat = { kind: 'chat', id: 'tab', sessionId: 'chat-1', threadId: 't1' } as unknown as WorkspaceTab;
const noSessionChat = { kind: 'chat', id: 'new', sessionId: null, threadId: 't1' } as unknown as WorkspaceTab;
const terminal = { kind: 'terminal', id: 'term' } as unknown as WorkspaceTab;

type Props = Partial<Parameters<typeof useVoiceConversationBinding>[0]>;
let root: ReturnType<typeof createRoot>;
const setFailed = vi.fn();

function Probe(props: Props): null {
  useVoiceConversationBinding({
    activeThread: thread, callActive: false, composerOwnerTab: chat, conversationRetry: 0, coreState: 'healthy',
    refresh: async () => [], setConversationSyncFailed: setFailed, voiceInputEnabled: true,
    ...props,
  });
  return null;
}
const render = async (props: Props): Promise<void> => {
  await act(async () => { root.render(<Probe {...props} />); });
  await act(async () => { await Promise.resolve(); });
};

beforeEach(() => { vi.clearAllMocks(); root = createRoot(document.createElement('div')); });
afterEach(async () => { await act(async () => { root.unmount(); }); });

test('an eligible project chat is named, and the previous binding is released first', async () => {
  await render({});
  expect(voice.release).toHaveBeenCalledTimes(1);
  expect(voice.bind).toHaveBeenCalledWith('chat-1');
});

test('any other screen binds to no chat, so the hotkey works everywhere', async () => {
  for (const props of [{ composerOwnerTab: null }, { composerOwnerTab: terminal }, { composerOwnerTab: noSessionChat }, { activeThread: null }]) {
    voice.bind.mockClear();
    await render(props);
    expect(voice.bind, JSON.stringify(Object.keys(props))).toHaveBeenCalledWith(null);
  }
});

test('a chat that belongs to another worktree than the one on screen is not named', async () => {
  await render({ composerOwnerTab: { ...chat, threadId: 'other-worktree' } as WorkspaceTab });
  expect(voice.bind).toHaveBeenLastCalledWith(null);
});

test('a chat in its own window is named even when this window shows another worktree', async () => {
  await render({ composerOwnerTab: { ...chat, threadId: 'other-worktree' } as WorkspaceTab, ownerInWindow: true });
  expect(voice.bind).toHaveBeenLastCalledWith('chat-1');
});

test('nothing is bound while voice is off or the runtime is not healthy', async () => {
  await render({ voiceInputEnabled: false });
  await render({ coreState: 'starting' as never });
  expect(voice.bind).not.toHaveBeenCalled();
});

test('moving between screens during a call neither releases nor rebinds until the call ends', async () => {
  await render({ callActive: false });
  voice.release.mockClear();
  voice.bind.mockClear();
  await render({ callActive: true, composerOwnerTab: null });
  expect(voice.release).not.toHaveBeenCalled();
  expect(voice.bind).not.toHaveBeenCalled();
  await render({ callActive: false, composerOwnerTab: null });
  expect(voice.release).toHaveBeenCalledTimes(1);
  expect(voice.bind).toHaveBeenCalledExactlyOnceWith(null);
});

test('a chat that gets its session after the first message is then bound', async () => {
  await render({ composerOwnerTab: noSessionChat });
  expect(voice.bind).toHaveBeenLastCalledWith(null);
  await render({ composerOwnerTab: { ...noSessionChat, sessionId: 'chat-2' } as WorkspaceTab });
  expect(voice.bind).toHaveBeenLastCalledWith('chat-2');
});

test('a failed bind is retried through the recovery path, not ignored', async () => {
  voice.bind.mockRejectedValueOnce(new Error('down'));
  const refresh = vi.fn(async () => [{ service: 'core', state: 'healthy' }] as never);
  await render({ refresh });
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(setFailed).toHaveBeenCalledWith(true);
});
