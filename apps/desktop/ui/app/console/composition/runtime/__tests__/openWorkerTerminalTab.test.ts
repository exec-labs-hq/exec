import { describe, expect, it, vi } from 'vitest';

import { emptyWorkspaceTabs } from '../../../../../entities/workspace-tab/model/state.js';
import { openStoredChatTab } from '../../../../../entities/workspace-tab/model/chat-tabs.js';
import type { WorkerView } from '../../../../../features/orchestration/public.js';
import { delegatedWorkerOpener, openWorkerTerminalTab } from '../delegatedWorkerOpener.js';
import { openWorkerChatTab } from '../../../../../features/orchestration/public.js';
import type { WorkspaceSplit } from '../../../../../features/workspace/public.js';

const worker = { id: 'w1', title: 'Verify auth', roleId: 'r', roleName: 'Verifier', liveness: 'working', failureCode: null, latestReport: null } as WorkerView;
const splitNavigation = () => ({ workspaceTabsRef: { current: emptyWorkspaceTabs() }, setWorkspaceSplit: vi.fn() });

describe('openWorkerTerminalTab', () => {
  it('opens and activates the worker tab when the person had closed it', () => {
    const state = openWorkerTerminalTab(emptyWorkspaceTabs(), worker, 'thread-1');
    expect(state.activeId).toBe('worker-tab-w1');
    expect(state.tabs.find((tab) => tab.id === 'worker-tab-w1')).toMatchObject({ kind: 'terminal', title: 'Verify auth' });
  });

  it('binds the tab to its own running terminal, so reopening never starts another', () => {
    const running = { ...worker, terminalSlotId: 'pty-1' } as WorkerView;
    const tab = openWorkerTerminalTab(emptyWorkspaceTabs(), running, 'thread-1').tabs.find((item) => item.id === 'worker-tab-w1');
    expect(tab).toMatchObject({ slotId: 'pty-1', launch: { kind: 'worker', ptyId: 'pty-1', workerId: 'w1' } });

    const queued = openWorkerTerminalTab(emptyWorkspaceTabs(), { ...worker, liveness: 'queued' } as WorkerView, 'thread-1').tabs[0];
    expect(queued).toMatchObject({ slotId: 'queued-w1', title: 'Verify auth (Queued)', launch: { ptyId: null } });
  });

  it('never opens a second tab for a worker whose tab is already open', () => {
    const open = openWorkerTerminalTab(emptyWorkspaceTabs(), worker, 'thread-1');
    const again = openWorkerTerminalTab(open, worker, 'thread-1');
    expect(again.activeId).toBe('worker-tab-w1');
    expect(again.tabs.filter((tab) => tab.id === 'worker-tab-w1')).toHaveLength(1);
  });
});

describe('delegatedWorkerOpener', () => {
  it('selects an existing managed parent placeholder in its split pane', () => {
    const parent = { ...worker, interfaceMode: 'managed' as const, conversationId: null, harnessId: 'opencode', modelId: null };
    let state = openWorkerChatTab(emptyWorkspaceTabs(), parent, 'thread-1');
    let split: WorkspaceSplit | null = { side: 'right', tabId: 'other', tabIds: ['other', state.activeId] };
    const ref = { current: state };
    delegatedWorkerOpener({ activeThreadId: 'thread-1', openSavedConversation: vi.fn(),
      workspaceTabsRef: ref,
      setWorkspaceSplit: (update) => { split = typeof update === 'function' ? update(split) : update; },
      setWorkspaceTabs: (update) => { state = typeof update === 'function' ? update(state) : update; },
    })(parent);
    expect(split?.tabId).toBe('worker-tab-w1');
  });
  it('does not open an orphan worker tab without an active workspace', () => {
    const setWorkspaceTabs = vi.fn();
    delegatedWorkerOpener({ ...splitNavigation(), activeThreadId: null, openSavedConversation: vi.fn(), setWorkspaceTabs })(
      { ...worker, interfaceMode: 'managed', conversationId: null });
    expect(setWorkspaceTabs).not.toHaveBeenCalled();
  });
  it.each(['starting', 'failed'] as const)('opens a managed %s worker without a conversation as a chat, never a terminal', (liveness) => {
    let state = emptyWorkspaceTabs();
    const openSavedConversation = vi.fn();
    const open = delegatedWorkerOpener({ ...splitNavigation(), activeThreadId: 'thread-1', openSavedConversation,
      setWorkspaceTabs: (update) => { state = typeof update === 'function' ? update(state) : update; } });
    open({ ...worker, interfaceMode: 'managed', harnessId: 'codex', conversationId: null, liveness });
    expect(state.tabs.find((tab) => tab.id === state.activeId)).toMatchObject({
      kind: 'chat', sessionId: null, delegation: { workerId: 'w1' }, workerOutcome: { liveness },
    });
    expect(state.tabs.some((tab) => tab.kind === 'terminal')).toBe(false);
    expect(openSavedConversation).not.toHaveBeenCalled();
  });

  it('opens nothing for a queued worker, which has no session or terminal yet', () => {
    const setWorkspaceTabs = vi.fn();
    const openSavedConversation = vi.fn();
    delegatedWorkerOpener({ ...splitNavigation(), activeThreadId: 'thread-1', openSavedConversation, setWorkspaceTabs })(
      { ...worker, interfaceMode: 'terminal', conversationId: null, liveness: 'queued' });
    expect(setWorkspaceTabs).not.toHaveBeenCalled();
    expect(openSavedConversation).not.toHaveBeenCalled();
  });

  it('opens a terminal worker as its terminal even though it carries an internal conversation id', () => {
    let state = emptyWorkspaceTabs();
    const openSavedConversation = vi.fn();
    delegatedWorkerOpener({ ...splitNavigation(), activeThreadId: 'thread-1', openSavedConversation,
      setWorkspaceTabs: (update) => { state = typeof update === 'function' ? update(state) : update; } })(
      { ...worker, interfaceMode: 'terminal', harnessId: 'terminal:curated:antigravity', conversationId: 'w1', terminalSlotId: 'pty-1' } as WorkerView);
    expect(openSavedConversation).not.toHaveBeenCalled();
    expect(state.tabs.find((tab) => tab.id === state.activeId)).toMatchObject({ kind: 'terminal', slotId: 'pty-1' });
  });

  it('opens a managed conversation through the saved chat path', () => {
    const openSavedConversation = vi.fn(async () => true);
    const setWorkspaceTabs = vi.fn();
    delegatedWorkerOpener({ ...splitNavigation(), activeThreadId: 'thread-1', openSavedConversation, setWorkspaceTabs })(
      { ...worker, interfaceMode: 'managed', conversationId: 'chat-1' });
    expect(openSavedConversation).toHaveBeenCalledWith({ conversationId: 'chat-1' });
    expect(setWorkspaceTabs).not.toHaveBeenCalled();
  });

  it('attaches worker context when reopening a dismissed managed chat directly', async () => {
    let state = emptyWorkspaceTabs();
    const openSavedConversation = vi.fn(async () => {
      state = openStoredChatTab(state, { id: 'chat-1', threadId: 'thread-1', title: 'My review', harnessId: 'codex', selectedModelId: null });
      return true;
    });
    delegatedWorkerOpener({ ...splitNavigation(), activeThreadId: 'thread-1', openSavedConversation,
      setWorkspaceTabs: (update) => { state = typeof update === 'function' ? update(state) : update; } })(
      { ...worker, interfaceMode: 'managed', conversationId: 'chat-1' });
    await Promise.resolve();
    expect(state.tabs.find((tab) => tab.id === 'chat-1')).toMatchObject({
      kind: 'chat', delegation: { workerId: 'w1' }, revealed: true, title: 'My review',
    });
  });
});
