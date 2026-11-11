import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { HarnessConversationSnapshot } from '../../../../entities/harness/model/conversation.js';
import type { WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';
import { useEnsureHarnessSession } from '../useEnsureHarnessSession.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const create = vi.hoisted(() => vi.fn());
vi.mock('../../../../platform/tauri/harness/sessions.js', () => ({ createHarnessSession: create }));

const ready = { binding: { sessionId: 'conv-9', harnessId: 'codex', modelId: 'gpt-5', nativeSessionId: null, adapterVersion: null } };
let tabs: WorkspaceTabsState;
let snapshots: Record<string, HarnessConversationSnapshot>;
let api: ReturnType<typeof useEnsureHarnessSession>;
let root: Root;
let accountId: string;
const activeThreadIdRef = { current: 'thread-open' };

function Probe(): null {
  api = useEnsureHarnessSession({
    activeThread: { id: 'thread-open' } as never,
    accountId, activeThreadIdRef,
    composerOwnerTab: null,
    harnessReadyByConversation: { current: {} },
    resumeManagedConversation: vi.fn(),
    setRestoredConversationSnapshots: (update) => {
      snapshots = typeof update === 'function' ? update(snapshots) : update;
    },
    setWorkspaceTabs: (update) => { tabs = typeof update === 'function' ? update(tabs) : update; },
  });
  return null;
}

beforeEach(async () => {
  accountId = 'account-a'; activeThreadIdRef.current = 'thread-open';
  create.mockReset().mockResolvedValue(ready);
  tabs = { tabs: [{ id: 'open-tab', kind: 'chat', title: 'Open', sessionId: 's', threadId: 'thread-open', harnessId: 'pi', selectedModelId: null }], activeId: 'open-tab' };
  snapshots = {};
  root = createRoot(document.createElement('div'));
  await act(async () => { root.render(<Probe />); });
});
afterEach(async () => { await act(async () => { root.unmount(); }); });

test('a chat started in another worktree is retained without polluting the visible tabs', async () => {
  const session = await api.startBackgroundChat('thread-other', 'codex', 'gpt-5');
  expect(create).toHaveBeenCalledWith('thread-other', 'codex', 'gpt-5');
  expect(session.binding.sessionId).toBe('conv-9');
  expect(tabs.activeId, 'the visible tab did not change').toBe('open-tab');
  const added = tabs.tabs.find((tab) => tab.kind === 'chat' && tab.sessionId === 'conv-9');
  expect(added).toBeUndefined();
  expect(tabs.tabs).toHaveLength(1);
  expect(snapshots['conv-9']?.binding.threadId, 'its history belongs to that worktree, not the open one').toBe('thread-other');
});

test('starting a chat in the open worktree still brings it forward, as before', async () => {
  await api.startFreshHarnessSession('codex', 'gpt-5');
  expect(tabs.tabs.find((tab) => tab.id === tabs.activeId)).toMatchObject({ sessionId: 'conv-9', threadId: 'thread-open' });
});

test('a worktree that cannot start a session leaves the tabs untouched', async () => {
  create.mockRejectedValueOnce(new Error('no'));
  const before = tabs;
  await expect(api.startBackgroundChat('thread-other', 'codex', null)).rejects.toThrow('no');
  expect(tabs).toBe(before);
});


test('a background completion after immediate worktree departure cannot insert its tab', async () => {
  let resolve!: (value: typeof ready) => void;
  create.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  const pending = api.startBackgroundChat('thread-open', 'codex', null);
  activeThreadIdRef.current = 'thread-other'; // Navigation commits this ref before React renders.
  resolve(ready); await pending;
  expect(tabs.tabs).toHaveLength(1);
});

test('a background completion from the previous account cannot update current caches', async () => {
  let resolve!: (value: typeof ready) => void;
  create.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  const pending = api.startBackgroundChat('thread-other', 'codex', null).catch(error => error);
  accountId = 'account-b'; await act(async () => root.render(<Probe />));
  resolve(ready);
  expect(await pending).toMatchObject({ name: 'cancelled' });
  expect(snapshots).toEqual({});
});
