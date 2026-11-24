import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Thread } from '../../../../entities/workspace/model/workspace.js';
import { loadStoredWorkspaceTabs, saveStoredWorkspaceTabs } from '../../../../entities/workspace-tab/model/browser-storage.js';
import { emptyWorkspaceTabs } from '../../../../entities/workspace-tab/model/state.js';
import { useWorkspaceTabsRuntime } from '../../../workspace/hooks/useWorkspaceTabsRuntime.js';
import { TerminalSessionOwner } from '../../runtime/session-owner/TerminalSessionOwner.js';
import type { TerminalStartCall } from '../../runtime/session-owner/contracts.js';
import { sendTerminalPrompt } from '../../runtime/terminalPromptDelivery.js';
import { useRetainedTerminalTabs } from '../../runtime/useRetainedTerminalTabs.js';
import { useTerminalTabCommands } from '../useTerminalTabCommands.js';
import { useTerminalPromptDelivery } from '../useTerminalPromptDelivery.js';

const native = vi.hoisted(() => ({ owner: null as TerminalSessionOwner | null, write: vi.fn(), ptyWrite: vi.fn(), screen: '', index: 0 }));
vi.mock('../../../orchestration/public.js', () => ({ orchestrationThreadSessionSeen: vi.fn() }));
vi.mock('../../runtime/terminalRuntime.js', () => ({
  createTerminalSessionId: () => `slot-${++native.index}`,
  terminalScreenText: () => native.screen,
  writeOrBufferTerminalOutput: (_threadId: string, _slotId: string, data: Uint8Array) => {
    native.write(data);
  },
  terminalOwner: {
    retain: (...args: Parameters<TerminalSessionOwner['retain']>) => native.owner!.retain(...args),
    release: (...args: Parameters<TerminalSessionOwner['release']>) => native.owner!.release(...args),
    reveal: (...args: Parameters<TerminalSessionOwner['reveal']>) => native.owner!.reveal(...args),
    setDataHandler: (...args: Parameters<TerminalSessionOwner['setDataHandler']>) => native.owner!.setDataHandler(...args),
    outputProgress: (...args: Parameters<TerminalSessionOwner['outputProgress']>) => native.owner!.outputProgress(...args),
    snapshot: (...args: Parameters<TerminalSessionOwner['snapshot']>) => native.owner!.snapshot(...args),
    subscribe: (...args: Parameters<TerminalSessionOwner['subscribe']>) => native.owner!.subscribe(...args),
  },
}));
vi.mock('../../runtime/terminalXterm.js', () => ({
  terminalViewRecord: () => ({ term: { write: native.write } }),
}));
vi.mock('../../../../platform/tauri/terminal/pty.js', () => ({ ptyWrite: native.ptyWrite, ptyWriteAgentPrompt: vi.fn() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const target: Thread = { id: 'target', repositoryId: 'r-target', title: 'Target', worktreePath: '/worktree/target', branch: 'main', state: 'active', lastActive: 1, pinned: false, createdAt: 1, updatedAt: 1 };
const other: Thread = { ...target, id: 'other', repositoryId: 'r-other', worktreePath: '/worktree/other' };
const agent = { id: 'terminal:curated:antigravity', name: 'AGY', icon: 'antigravity', acceptsLaunchPrompt: true };
let root: ReturnType<typeof createRoot>;
let workspace!: ReturnType<typeof useWorkspaceTabsRuntime>;
let delivery!: ReturnType<typeof useTerminalPromptDelivery>;
let route = 'home';
let accept!: () => void;
let starts: TerminalStartCall[];
const close = vi.fn(async () => undefined);
const send = vi.fn(sendTerminalPrompt);

function Probe() {
  workspace = useWorkspaceTabsRuntime({ navigation: { setRouteDirect: next => { route = typeof next === 'function' ? next(route) : next; }, setActiveTaskConversationId: vi.fn() } });
  const terminal = useTerminalTabCommands({
    activeThread: workspace.activeThreadId === other.id ? other : null,
    setRouteDirect: next => { route = next; }, setWorkspaceTabs: workspace.setWorkspaceTabs,
    workspaceTabs: workspace.workspaceTabs, stageWorkspaceTabsForThread: workspace.stageWorkspaceTabsForThread,
  });
  useRetainedTerminalTabs({ activeThreadId: workspace.activeThreadId, workspaceTabs: workspace.workspaceTabs,
    workspaceTabsByThreadRef: workspace.workspaceTabsByThreadRef, backgroundRevision: workspace.backgroundTabsRevision });
  delivery = useTerminalPromptDelivery({ activeThread: workspace.activeThreadId === other.id ? other : null,
    threads: [target, other], navigate: vi.fn(), openTerminalAgentTab: terminal.openTerminalAgentTab,
    openFreshTerminalAgentTab: terminal.openFreshTerminalAgentTab, stageFreshTerminalAgentTab: terminal.stageFreshTerminalAgentTab,
    revealThread: workspace.openThreadWorkspace, sendTerminalPrompt: send, workspaceTabs: workspace.workspaceTabs });
  return null;
}

beforeEach(async () => {
  vi.useFakeTimers(); localStorage.clear(); native.index = 0; native.screen = ''; native.write.mockClear(); close.mockClear(); send.mockClear(); native.ptyWrite.mockReset(); starts = []; route = 'home';
  native.owner = new TerminalSessionOwner({ start: async call => { starts.push(call); await new Promise<void>(resolve => { accept = resolve; }); }, close }, () => 'wire-target');
  root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Probe />));
});
afterEach(async () => { await act(async () => root.unmount()); vi.useRealTimers(); native.owner = null; });

test.each([false, true])('voice starts in the selected worktree without replacing Home or another workspace (other=%s)', async (activeOther) => {
  if (activeOther) {
    await act(async () => workspace.openThreadWorkspace(other.id));
    await act(async () => workspace.setWorkspaceTabs({ tabs: [{ id: 'draft', kind: 'chat', title: 'Unsaved', sessionId: null, threadId: other.id, harnessId: null, selectedModelId: null }], activeId: 'draft' }));
  }
  const previousTabs = workspace.workspaceTabs;
  const previousRoute = route;
  let acknowledged = false;
  let failure: unknown;
  let request!: Promise<void>;
  await act(async () => {
    request = delivery.prefillTerminalAgentPrompt(agent, 'Print terminal voice check', target.id, true, { confirmLaunch: true, background: true })
      .then(() => { acknowledged = true; }, error => { failure = error; });
    await Promise.resolve();
  });
  expect(route).toBe(previousRoute);
  expect(workspace.activeThreadId).toBe(activeOther ? other.id : null);
  expect(workspace.workspaceTabs).toBe(previousTabs);
  expect(starts).toHaveLength(1);
  expect(starts[0]).toMatchObject({ threadId: target.id, cwd: target.worktreePath, launch: { kind: 'agent', agentId: agent.id, prompt: 'Print terminal voice check' } });
  expect(acknowledged).toBe(false);
  const owned = workspace.workspaceTabsByThreadRef.current[target.id]!;
  expect(owned.tabs).toHaveLength(1);
  const tab = owned.tabs[0]!;
  expect(tab.kind).toBe('terminal');
  if (tab.kind !== 'terminal') throw new Error('Missing target terminal');
  expect(native.owner!.snapshot(target.id, tab.slotId)?.refs).toBeGreaterThan(0);
  const output = new Uint8Array([116, 101, 114, 109]);
  starts[0]!.onData(output);
  expect(native.write).toHaveBeenCalledWith(output);
  await act(async () => { accept(); await request; });
  expect(failure).toBeUndefined(); expect(acknowledged).toBe(true);
  expect(loadStoredWorkspaceTabs(target.id)?.tabs[0]).not.toHaveProperty('launch.prompt');
  expect(loadStoredWorkspaceTabs(target.id)?.tabs[0]).not.toHaveProperty('startOnRetain');
  await act(async () => workspace.openThreadWorkspace(target.id));
  expect(workspace.workspaceTabs.tabs[0]?.id).toBe(tab.id);
  expect(starts).toHaveLength(1);
  await act(async () => workspace.setWorkspaceTabs(emptyWorkspaceTabs()));
  await native.owner!.whenSettled(target.id, tab.slotId);
  expect(close).toHaveBeenCalledOnce();
});

test('staging hydrates saved target tabs and leaves missing-update no-op semantics intact', async () => {
  const saved = { ...emptyWorkspaceTabs(), tabs: [{ id: 'saved-terminal', kind: 'terminal' as const, title: 'Saved', threadId: target.id, slotId: 'saved-slot', cwd: target.worktreePath, launch: { kind: 'shell' as const } }], activeId: 'saved-terminal' };
  saveStoredWorkspaceTabs(target.id, saved);
  const update = vi.fn((state: ReturnType<typeof emptyWorkspaceTabs>) => state);
  workspace.updateWorkspaceTabsForThread('not-open', update);
  expect(update).not.toHaveBeenCalled();
  await act(async () => workspace.stageWorkspaceTabsForThread(target.id, state => state));
  expect(workspace.workspaceTabsByThreadRef.current[target.id]).toEqual(saved);
  expect(workspace.activeThreadId).toBeNull();
});

test('failed native start refuses handoff without navigating', async () => {
  native.owner = new TerminalSessionOwner({ start: async () => { throw new Error('native failed'); }, close }, () => 'failed-wire');
  let failed: unknown;
  await act(async () => {
    void delivery.prefillTerminalAgentPrompt(agent, 'x', target.id, true, { confirmLaunch: true, background: true }).catch(error => { failed = error; });
  });
  expect(failed).toBeInstanceOf(Error);
  expect(route).toBe('home');
  expect(workspace.activeThreadId).toBeNull();
});

test('unmount releases the background ownership reference and closes its accepted native process', async () => {
  let request!: Promise<void>;
  await act(async () => { request = delivery.prefillTerminalAgentPrompt(agent, 'x', target.id, true, { confirmLaunch: true, background: true }); });
  await act(async () => { accept(); await request; });
  const tab = workspace.workspaceTabsByThreadRef.current[target.id]!.tabs[0]!;
  if (tab.kind !== 'terminal') throw new Error('Missing target terminal');
  await act(async () => root.unmount());
  await native.owner!.whenSettled(target.id, tab.slotId);
  expect(close).toHaveBeenCalledOnce();
  root = createRoot(document.createElement('div'));
});

test('background dispatch to the visible target keeps its current tab selected', async () => {
  await act(async () => workspace.openThreadWorkspace(target.id));
  await act(async () => workspace.setWorkspaceTabs({ tabs: [{ id: 'current', kind: 'chat', title: 'Current', sessionId: null, threadId: target.id, harnessId: null, selectedModelId: null }], activeId: 'current' }));
  let request!: Promise<void>;
  await act(async () => { request = delivery.prefillTerminalAgentPrompt(agent, 'x', target.id, true, { confirmLaunch: true, background: true }); });
  expect(workspace.workspaceTabs.activeId).toBe('current');
  expect(workspace.workspaceTabs.tabs).toHaveLength(2);
  expect(starts).toHaveLength(1);
  await act(async () => { accept(); await request; });
});

test('closing a staged terminal before native acceptance cannot acknowledge delivery', async () => {
  let acknowledged = false; let failed: unknown; let request!: Promise<void>;
  await act(async () => {
    request = delivery.prefillTerminalAgentPrompt(agent, 'x', target.id, true, { confirmLaunch: true, background: true })
      .then(() => { acknowledged = true; }, error => { failed = error; });
  });
  await act(async () => workspace.stageWorkspaceTabsForThread(target.id, () => emptyWorkspaceTabs()));
  await act(async () => { accept(); await request; });
  expect(acknowledged).toBe(false);
  expect(failed).toBeInstanceOf(Error);
  expect(close).toHaveBeenCalledOnce();
});

test('typed fallback starts the background agent before sending and submitting its prompt', async () => {
  let acknowledged = false; let failed: unknown; let request!: Promise<void>;
  native.ptyWrite.mockImplementation(async (_wire: string, text: string) => { starts[0]!.onData(new TextEncoder().encode(text)); });
  await act(async () => {
    request = delivery.prefillTerminalAgentPrompt({ ...agent, acceptsLaunchPrompt: false }, 'Print terminal voice check', target.id, true, { confirmLaunch: true, background: true })
      .then(() => { acknowledged = true; }, error => { failed = error; });
  });
  expect(starts[0]!.launch).not.toHaveProperty('prompt', expect.any(String));
  expect(native.ptyWrite).not.toHaveBeenCalled();
  expect(acknowledged).toBe(false);
  await act(async () => { accept(); await Promise.resolve(); starts[0]!.onData(new TextEncoder().encode('Ready> ')); await vi.advanceTimersByTimeAsync(1_000); await request; });
  expect(native.ptyWrite.mock.calls.map(call => call[1])).toEqual(['Print terminal voice check', '\r']);
  expect(failed).toBeUndefined();
  expect(route).toBe('home'); expect(acknowledged).toBe(true);
});

test.each(['Ready> ', 'Choose a color scheme\nDark\nLight'])(
  'a manual Voice handoff reveals the right worktree and sends nothing after delayed output %s', async screen => {
    await act(async () => workspace.openThreadWorkspace(other.id));
    const twin = { id: 'terminal:managed:opencode', name: 'OpenCode', icon: 'opencode' };
    let failure: unknown;
    await act(async () => {
      await delivery.prefillTerminalAgentPrompt(twin, 'Read the README', target.id, true, { confirmLaunch: true, background: true })
        .catch(error => { failure = error; });
    });
    expect(failure).toMatchObject({ message: expect.stringContaining('not sent') });
    expect(workspace.activeThreadId).toBe(target.id);
    expect(workspace.workspaceTabs.tabs[0]?.id).toBe(workspace.workspaceTabs.activeId);
    expect(starts).toHaveLength(1);
    expect(starts[0]).toMatchObject({ threadId: target.id, launch: { kind: 'agent', agentId: twin.id } });
    expect(starts[0]?.launch).not.toHaveProperty('prompt', expect.any(String));
    await act(async () => {
      accept();
      await vi.advanceTimersByTimeAsync(1_000);
      native.screen = screen;
      starts[0]!.onData(new TextEncoder().encode(screen));
      await vi.advanceTimersByTimeAsync(3_000);
    });
    expect(send).not.toHaveBeenCalled();
    expect(native.ptyWrite).not.toHaveBeenCalled();
  },
);
