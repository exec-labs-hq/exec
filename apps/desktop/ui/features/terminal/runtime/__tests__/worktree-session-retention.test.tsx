import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { pruneWorkspaceTabs } from '../../../../entities/workspace-tab/model/limits.js';
import type { WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';
import type { TerminalWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import type { TerminalLaunch, TerminalStartCall } from '../session-owner/contracts.js';
import { TerminalSessionOwner } from '../session-owner/TerminalSessionOwner.js';
import { useRetainedTerminalTabs } from '../useRetainedTerminalTabs.js';

const ownerRef = vi.hoisted(() => ({ current: null as TerminalSessionOwner | null }));
vi.mock('../terminalRuntime.js', () => ({
  writeOrBufferTerminalOutput: vi.fn(),
  terminalOwner: {
    retain: (...args: Parameters<TerminalSessionOwner['retain']>) => ownerRef.current!.retain(...args),
    release: (...args: Parameters<TerminalSessionOwner['release']>) => ownerRef.current!.release(...args),
  },
}));

function fixture() {
  const starts: TerminalStartCall[] = [];
  const close = vi.fn().mockResolvedValue(undefined);
  const owner = new TerminalSessionOwner({
    start: async (call) => { starts.push(call); }, close,
  }, () => `wire-${starts.length + 1}`);
  return { owner, starts, close };
}

function tab(threadId: string, slotId: string, launch: TerminalLaunch): TerminalWorkspaceTab {
  return { id: `${threadId}:${slotId}`, kind: 'terminal', title: slotId, threadId, slotId, cwd: '/repo', launch };
}

const agent: TerminalLaunch = { kind: 'agent', agentId: 'antigravity', agentName: 'Antigravity', icon: '' };
const fork: TerminalLaunch = { kind: 'agent-session', ticketId: 'fork-ticket', agentName: 'Antigravity', icon: '' };
const worker: TerminalLaunch = { kind: 'worker', roleId: 'review', roleName: 'Review', ptyId: 'worker-pty' };

it('switching to a busy worktree preserves background agents and their output until explicitly closed', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const { owner, starts, close } = fixture();
  ownerRef.current = owner;
  const agents = [tab('a', 'agent', agent), tab('a', 'fork', fork), tab('a', 'worker', worker)];
  const a: WorkspaceTabsState = { tabs: agents, activeId: agents[0]!.id };
  const b: WorkspaceTabsState = {
    tabs: Array.from({ length: 11 }, (_, index) => tab('b', `shell-${index}`, { kind: 'shell' })),
    activeId: 'b:shell-10',
  };
  const cache = { current: {} as Record<string, WorkspaceTabsState> };
  function Retention({ state, threadId }: { state: WorkspaceTabsState; threadId: string }) {
    useRetainedTerminalTabs({ activeThreadId: threadId, workspaceTabs: state, workspaceTabsByThreadRef: cache });
    return null;
  }
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Retention state={a} threadId="a" />));
    for (const entry of agents) await owner.reveal(entry.threadId, entry.slotId, entry.cwd, entry.launch);
    const wires = starts.map((call) => call.wireId);
    const output = vi.fn();
    owner.setDataHandler('a', 'agent', '/repo', output, agent);
    cache.current.a = a;
    await act(async () => root.render(<Retention state={b} threadId="b" />));
    for (const entry of agents) await owner.whenSettled('a', entry.slotId);
    expect(close).not.toHaveBeenCalled();
    starts[0]!.onData(new Uint8Array([65]));
    expect(output).toHaveBeenCalledOnce();
    cache.current.b = b;
    await act(async () => root.render(<Retention state={a} threadId="a" />));
    for (const entry of agents) await owner.reveal('a', entry.slotId, entry.cwd, entry.launch);
    expect(starts).toHaveLength(3);
    expect(agents.map((entry) => owner.snapshot('a', entry.slotId)?.wireId)).toEqual(wires);
    delete cache.current.a;
    await act(async () => root.render(<Retention state={b} threadId="b" />));
    for (const entry of agents) await owner.whenSettled('a', entry.slotId);
    expect(close).toHaveBeenCalledTimes(3);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    ownerRef.current = null;
  }
});

it.each([agent, fork])('an ended $kind stays closed on return until explicit Restart', async (launch) => {
  const { owner, starts } = fixture();
  owner.retain('a', 'slot', '/repo', launch);
  await owner.reveal('a', 'slot', '/repo', launch);
  starts[0]!.onExit();
  await owner.whenSettled('a', 'slot');
  await owner.reveal('a', 'slot', '/repo', launch);
  expect(starts).toHaveLength(1);
  expect(owner.snapshot('a', 'slot')?.state).toBe('closed');
  await owner.restart('a', 'slot');
  expect(starts).toHaveLength(2);
  expect(owner.snapshot('a', 'slot')?.state).toBe('live');
  await owner.closeThread('a');
});

it('the workspace tab limit keeps every open agent while pruning ordinary tabs', () => {
  const agents = [tab('a', 'agent', agent), tab('a', 'fork', fork), tab('a', 'worker', worker)];
  const shells = Array.from({ length: 31 }, (_, index) => tab('a', `shell-${index}`, { kind: 'shell' }));
  const pruned = pruneWorkspaceTabs({ tabs: [...agents, ...shells], activeId: shells.at(-1)!.id });
  expect(pruned.tabs).toHaveLength(30);
  for (const entry of agents) expect(pruned.tabs).toContain(entry);
  expect(pruned.tabs).not.toContain(shells[0]);
});

it('a terminal shown in its own window is not held here, and is held again when it returns', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const { owner } = fixture();
  ownerRef.current = owner;
  const shell = tab('a', 'shell', { kind: 'shell' });
  const stateWith = (entry: TerminalWorkspaceTab): WorkspaceTabsState => ({ tabs: [entry], activeId: entry.id });
  const cache = { current: {} as Record<string, WorkspaceTabsState> };
  function Retention({ state }: { state: WorkspaceTabsState }) {
    useRetainedTerminalTabs({ activeThreadId: 'a', workspaceTabs: state, workspaceTabsByThreadRef: cache });
    return null;
  }
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Retention state={stateWith(shell)} />));
    await owner.reveal('a', 'shell', '/repo', shell.launch);
    expect(owner.snapshot('a', 'shell')?.refs).toBe(1);
    await act(async () => root.render(<Retention state={stateWith({ ...shell, detachedWindow: 'tab-aaaaaaaaaaaa' })} />));
    expect(owner.snapshot('a', 'shell')?.refs ?? 0).toBe(0);
    await act(async () => root.render(<Retention state={stateWith(shell)} />));
    expect(owner.snapshot('a', 'shell')?.refs).toBe(1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    ownerRef.current = null;
  }
});
