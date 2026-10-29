import { act, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { HarnessConversationSnapshot } from '../../../../entities/harness/model/conversation.js';
import { closeTab, type WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';
import type { RunView, WorkerView } from '../../model/contracts.js';
import { useDelegatedWorkerTabs } from '../useDelegatedWorkerTabs.js';

const openHarnessConversation = vi.fn();
vi.mock('../../../../platform/tauri/harness/conversations.js', () => ({
  openHarnessConversation: (id: string) => openHarnessConversation(id),
}));

function worker(id: string, parentWorkerId: string | null, conversationId: string | null): WorkerView {
  return {
    id, parentWorkerId, role: parentWorkerId ? 'worker' : 'orchestrator', headline: null,
    roleId: 'builtin_investigator', roleName: 'Investigator', planner: false, title: `Worker ${id}`,
    mutationCapability: 'read_only', liveness: 'working', generation: 1, interfaceMode: 'managed',
    harnessId: 'codex', modelId: null, conversationId, lastActivity: null, latestReport: null,
    lastEventAtMs: 0, startedAtMs: 0, endedAtMs: null, mayHaveMutated: false, failureCode: null,
    holdsWriteLease: false, path: parentWorkerId ? `/root/${id}` : '/root',
  };
}

const run = (workers: WorkerView[]): RunView => ({
  runId: 'run-1', threadId: 'thread-1', parentConversationId: 'conv-root', parentTitle: 'Chat',
  createdAtMs: 0, planDecision: null, workers,
});

const snapshotFor = (id: string): HarnessConversationSnapshot => ({
  binding: { id, threadId: 'thread-1', harnessId: 'codex', selectedModelId: null },
} as unknown as HarnessConversationSnapshot);

const PARENT_TAB = { id: 'conv-root', kind: 'chat', title: 'Chat', sessionId: 'conv-root',
  threadId: 'thread-1', harnessId: 'codex', selectedModelId: null } as const;

/** What the hook did to the workspace, read from outside the component. */
interface Probe {
  tabs: WorkspaceTabsState;
  setTabs: (update: (current: WorkspaceTabsState) => WorkspaceTabsState) => void;
}

function Harness({ current, probe }: { current: RunView; probe: Probe }): null {
  const [tabs, setTabs] = useState<WorkspaceTabsState>({ tabs: [PARENT_TAB], activeId: 'conv-root' });
  const ref = useRef(tabs);
  ref.current = tabs;
  const [, setSnapshots] = useState<Record<string, HarnessConversationSnapshot>>({});
  useDelegatedWorkerTabs({
    activeThreadId: 'thread-1',
    orchestrationRunsByThread: new Map([['thread-1', current]]),
    setRestoredConversationSnapshots: setSnapshots,
    setWorkspaceTabs: setTabs,
    warmManagedConversationWhenIdle: () => undefined,
    workspaceTabsRef: ref,
  });
  probe.tabs = tabs;
  probe.setTabs = setTabs;
  return null;
}

describe('useDelegatedWorkerTabs', () => {
  let host: HTMLDivElement;
  let root: Root;
  const probe = {} as Probe;
  const ids = (): string[] => probe.tabs.tabs.map((tab) => tab.id);
  const show = async (current: RunView): Promise<void> => {
    await act(async () => root.render(<Harness current={current} probe={probe} />));
  };

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    openHarnessConversation.mockReset();
    openHarnessConversation.mockImplementation(async (id: string) => snapshotFor(id));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it('opens each started worker as a tab with its role, and leaves the parent chat active', async () => {
    await show(run([worker('root', null, 'conv-root'), worker('a', 'root', 'conv-a'), worker('b', 'root', 'conv-b')]));
    expect(ids()).toEqual(['conv-root', 'conv-a', 'conv-b']);
    expect(probe.tabs.tabs[1]).toMatchObject({
      title: 'Worker a',
      delegation: { workerId: 'a', roleName: 'Investigator' },
    });
    expect(probe.tabs.activeId).toBe('conv-root');
    expect(openHarnessConversation).not.toHaveBeenCalledWith('conv-root');
  });

  it('does not open a tab for a worker that has no conversation yet', async () => {
    await show(run([worker('root', null, 'conv-root'), worker('a', 'root', null)]));
    expect(ids()).toEqual(['conv-root']);
  });

  it('opens the tab once the conversation is attached, on the next snapshot', async () => {
    await show(run([worker('root', null, 'conv-root'), worker('a', 'root', null)]));
    await show(run([worker('root', null, 'conv-root'), worker('a', 'root', 'conv-a')]));
    expect(ids()).toEqual(['conv-root', 'conv-a']);
  });

  it('retries on the next snapshot when a tab could not open yet', async () => {
    const workers = [worker('root', null, 'conv-root'), worker('a', 'root', 'conv-a')];
    openHarnessConversation.mockRejectedValueOnce(new Error('not ready'));
    await show(run(workers));
    expect(ids()).toEqual(['conv-root']);
    await show(run([...workers]));
    expect(ids()).toEqual(['conv-root', 'conv-a']);
  });

  it('does not bring back a worker tab the person closed', async () => {
    const workers = [worker('root', null, 'conv-root'), worker('a', 'root', 'conv-a')];
    await show(run(workers));
    expect(ids()).toContain('conv-a');
    await act(async () => probe.setTabs((current) => closeTab(current, 'conv-a')));
    await show(run([...workers]));
    expect(ids()).toEqual(['conv-root']);
  });

  // A real run: the terminal builder's row carried its own id as `conversationId`, so it opened as
  // a chat tab titled "Worker" while its live terminal was never shown.
  const terminalWorker = (): WorkerView => ({
    ...worker('t', 'root', 't'), interfaceMode: 'terminal', harnessId: 'terminal:curated:antigravity',
    terminalSlotId: 'worker-t-g1',
  });

  it('gives a queued managed worker no tab, then binds its chat once the session exists', async () => {
    await show(run([worker('root', null, 'conv-root'), { ...worker('a', 'root', null), liveness: 'queued' }]));
    expect(ids()).toEqual(['conv-root']);
    await show(run([worker('root', null, 'conv-root'), worker('a', 'root', 'conv-a')]));
    expect(probe.tabs.tabs.filter((tab) => tab.kind === 'chat' && tab.sessionId === 'conv-a')).toHaveLength(1);
    expect(probe.tabs.activeId).toBe('conv-root');
  });

  it('gives a terminal worker no tab until it has a running terminal', async () => {
    const waiting = { ...terminalWorker(), conversationId: null, terminalSlotId: null, liveness: 'queued' as const };
    await show(run([worker('root', null, 'conv-root'), waiting]));
    expect(ids()).toEqual(['conv-root']);
    await show(run([worker('root', null, 'conv-root'), terminalWorker()]));
    expect(probe.tabs.tabs.find((tab) => tab.kind === 'terminal')).toMatchObject({ slotId: 'worker-t-g1' });
  });

  // A queued request is listed under one id and starts as a worker under another, so a placeholder
  // opened for the first was never filled and read "Queued" for good.
  it('closes a placeholder whose queued request became a worker under another id', async () => {
    await show(run([worker('root', null, 'conv-root')]));
    await act(async () => probe.setTabs((current) => ({ ...current, tabs: [...current.tabs,
      { ...PARENT_TAB, id: 'worker-tab-queued_t', sessionId: null as unknown as string, title: 'Waiting',
        delegation: { workerId: 'queued_t', roleName: 'Builder' } }] })));
    await show(run([worker('root', null, 'conv-root'), terminalWorker()]));
    expect(probe.tabs.tabs.some((tab) => tab.id === 'worker-tab-queued_t')).toBe(false);
  });

  it('adds delegation context when a worker chat was opened by click before automatic admission', async () => {
    await show(run([worker('root', null, 'conv-root')]));
    await act(async () => probe.setTabs((current) => ({ ...current, tabs: [...current.tabs,
      { ...PARENT_TAB, id: 'conv-a', sessionId: 'conv-a', title: 'Worker a' }], activeId: 'conv-a' })));
    await show(run([worker('root', null, 'conv-root'), worker('a', 'root', 'conv-a')]));
    expect(probe.tabs.tabs.find((tab) => tab.id === 'conv-a')).toMatchObject({ delegation: { workerId: 'a' } });
  });
  it('opens a terminal worker as its terminal tab even though it carries an internal conversation id', async () => {
    await show(run([worker('root', null, 'conv-root'), terminalWorker()]));
    expect(probe.tabs.tabs.filter((tab) => tab.kind === 'chat' && tab.delegation?.workerId === 't')).toHaveLength(0);
    expect(probe.tabs.tabs.find((tab) => tab.kind === 'terminal')).toMatchObject({
      slotId: 'worker-t-g1', delegation: { workerId: 't' }, launch: { kind: 'worker', ptyId: 'worker-t-g1' },
    });
    expect(openHarnessConversation).not.toHaveBeenCalledWith('t');
  });

  it('replaces the chat tab an earlier build opened for a terminal worker', async () => {
    await show(run([worker('root', null, 'conv-root')]));
    await act(async () => probe.setTabs((current) => ({ ...current, tabs: [...current.tabs,
      { ...PARENT_TAB, id: 'stale', sessionId: 't', title: 'Worker', delegation: { workerId: 't', roleName: 'Builder' } }] })));
    await show(run([worker('root', null, 'conv-root'), terminalWorker()]));
    expect(probe.tabs.tabs.some((tab) => tab.id === 'stale')).toBe(false);
    expect(probe.tabs.tabs.some((tab) => tab.kind === 'terminal' && tab.delegation?.workerId === 't')).toBe(true);
  });
});
