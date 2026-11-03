import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useAgentSessionCommands } from '../useAgentSessionCommands.js';
import type { AgentSessionSummary } from '../../../../entities/agent-session/model/contracts.js';
import type { Thread } from '../../../../entities/workspace/model/workspace.js';
import { useRepositoryUserNavigation } from '../../../projects/public.js';

const native = vi.hoisted(() => ({ continue: vi.fn(), source: vi.fn(), resume: vi.fn(), create: vi.fn(), send: vi.fn() }));
vi.mock('../../../../platform/tauri/harness/agent-sessions.js', () => ({ agentSessionContinue: native.continue, agentSessionGetSourcePath: native.source, agentSessionResume: native.resume }));
vi.mock('../../../../platform/tauri/harness/sessions.js', () => ({ createHarnessSession: native.create, sendHarnessText: native.send }));
const recordNavigation = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../../../../platform/tauri/projects/navigation.js', () => ({ recordRepositoryUserNavigation: recordNavigation }));

it('refuses a terminal destination that is unavailable in the current catalog', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  native.source.mockClear();
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  const prefillTerminalAgentPrompt = vi.fn();
  const options = {
    activeRepositoryId: 'r', activeThread: { id: 't', repositoryId: 'r', worktreePath: '/tmp' } as Thread,
    activeThreadIdRef: { current: 't' }, createTerminalSessionId: () => 'slot', harnessReadyByConversation: { current: {} },
    terminalAgents: [], prefillTerminalAgentPrompt, openThreadWorkspace: vi.fn(),
    setRouteDirect: vi.fn(), setWorkspaceTabs: vi.fn(), workspaceTabs: { tabs: [], activeId: '' },
    workspaceTabsByThreadRef: { current: {} }, workspaceThreads: [],
  };
  let commands!: ReturnType<typeof useAgentSessionCommands>;
  function Probe(): null { commands = useAgentSessionCommands(options); return null; }
  try {
    await act(async () => root.render(<Probe />));
    await act(async () => { expect(await commands.continueAgentSession({ id: 'as_123' } as AgentSessionSummary, 'terminal:curated:antigravity')).toBe('destination_unavailable'); });
    expect(prefillTerminalAgentPrompt).not.toHaveBeenCalled();
    expect(native.source).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it('uses the same supported terminal launch handoff from the Sessions fork selector', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  native.source.mockResolvedValue({ continuationPrompt: 'Read the entire transcript at /history.md' });
  native.continue.mockClear();
  const prefillTerminalAgentPrompt = vi.fn().mockResolvedValue(undefined);
  const recordThreadUse = vi.fn(async () => undefined);
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  const agent = { id: 'terminal:curated:antigravity', enabled: true, readiness: 'ready' as const, displayName: 'Antigravity', icon: 'antigravity', acceptsLaunchPrompt: true };
  let commands!: ReturnType<typeof useAgentSessionCommands>;
  function Probe(): null {
    commands = useAgentSessionCommands({
      activeRepositoryId: 'r', activeThread: { id: 't', repositoryId: 'r' } as Thread, activeThreadIdRef: { current: 't' },
      createTerminalSessionId: () => 'slot', harnessReadyByConversation: { current: {} },
      openThreadWorkspace: vi.fn(),
      terminalAgents: [agent], prefillTerminalAgentPrompt, recordThreadUse,
      setRouteDirect: vi.fn(), setWorkspaceTabs: vi.fn(), workspaceTabs: { tabs: [], activeId: '' },
      workspaceTabsByThreadRef: { current: {} }, workspaceThreads: [],
    });
    return null;
  }
  try {
    await act(async () => root.render(<Probe />));
    await act(async () => { expect(await commands.continueAgentSession({ id: 'as_123' } as AgentSessionSummary, agent.id)).toBeNull(); });
    expect(prefillTerminalAgentPrompt).toHaveBeenCalledWith({ id: agent.id, name: agent.displayName, icon: agent.icon, acceptsLaunchPrompt: true }, 'Read the entire transcript at /history.md', 't', true);
    expect(native.continue).not.toHaveBeenCalled();
    expect(recordThreadUse).toHaveBeenCalledExactlyOnceWith('t');
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it('does not insert or send a managed fork if the worktree changes during session creation', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  native.continue.mockResolvedValue({ kind: 'managed', harnessId: 'codex', ticketId: 'handoff-ticket', displayText: 'Fork' });
  native.send.mockClear();
  let finish!: (value: unknown) => void;
  native.create.mockImplementation(() => new Promise((r) => { finish = r; }));
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  const activeThreadIdRef = { current: 't' }, setWorkspaceTabs = vi.fn();
  let commands!: ReturnType<typeof useAgentSessionCommands>;
  function Probe(): null {
    commands = useAgentSessionCommands({
      activeRepositoryId: 'r', activeThread: { id: 't', repositoryId: 'r' } as Thread, activeThreadIdRef,
      createTerminalSessionId: () => 'slot', harnessReadyByConversation: { current: {} },
      terminalAgents: [], prefillTerminalAgentPrompt: vi.fn(), openThreadWorkspace: vi.fn(),
      setRouteDirect: vi.fn(), setWorkspaceTabs, workspaceTabs: { tabs: [], activeId: '' },
      workspaceTabsByThreadRef: { current: {} }, workspaceThreads: [],
    });
    return null;
  }
  try {
    await act(async () => root.render(<Probe />));
    const pending = commands.continueAgentSession({ id: 'as_123' } as AgentSessionSummary, 'chat:codex');
    await vi.waitFor(() => expect(native.create).toHaveBeenCalled());
    activeThreadIdRef.current = 'other';
    await act(async () => { finish({ binding: { sessionId: 'new', harnessId: 'codex', modelId: null } }); await pending; });
    expect(setWorkspaceTabs).not.toHaveBeenCalled();
    expect(native.send).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it.each(['terminal:curated:antigravity', 'chat:codex'])('does not launch %s after the worktree changes during navigation persistence', async destination => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  native.source.mockResolvedValue({ continuationPrompt: 'Continue this work' });
  native.continue.mockResolvedValue({ kind: 'managed', harnessId: 'codex', ticketId: 'ticket', displayText: 'Continue' });
  native.create.mockClear().mockResolvedValue({ binding: { sessionId: 'new', harnessId: 'codex', modelId: null } });
  const host = document.createElement('div'); const root = createRoot(host);
  const activeThreadIdRef = { current: 't' }, prefillTerminalAgentPrompt = vi.fn();
  let release!: () => void;
  const recordThreadUse = vi.fn(() => new Promise<void>(resolve => { release = resolve; }));
  let commands!: ReturnType<typeof useAgentSessionCommands>;
  function Probe() {
    commands = useAgentSessionCommands({
      activeRepositoryId: 'r', activeThread: { id: 't', repositoryId: 'r' } as Thread, activeThreadIdRef,
      recordThreadUse, createTerminalSessionId: () => 'slot', harnessReadyByConversation: { current: {} },
      terminalAgents: [{ id: 'terminal:curated:antigravity', enabled: true, readiness: 'ready', displayName: 'Antigravity', icon: 'a', acceptsLaunchPrompt: true }],
      prefillTerminalAgentPrompt, openThreadWorkspace: vi.fn(), setRouteDirect: vi.fn(), setWorkspaceTabs: vi.fn(),
      workspaceTabs: { tabs: [], activeId: '' }, workspaceTabsByThreadRef: { current: {} }, workspaceThreads: [],
    }); return null;
  }
  try {
    await act(async () => root.render(<Probe />));
    const request = commands.continueAgentSession({ id: 'source' } as AgentSessionSummary, destination);
    await vi.waitFor(() => expect(recordThreadUse).toHaveBeenCalled());
    activeThreadIdRef.current = 'other';
    await act(async () => { release(); });
    await expect(request).resolves.toBe('working_copy_unavailable');
    expect(prefillTerminalAgentPrompt).not.toHaveBeenCalled(); expect(native.create).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); }
});

it.each(['resume', 'managed Continue', 'terminal Continue'].flatMap(action =>
  ['newer destination', 'account change', 'unmount'].map(change => ({ action, change }))))(
  'a delayed $action cannot record or reopen its old worktree after $change', async ({ action, change }) => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    recordNavigation.mockClear();
    let release!: (value: unknown) => void;
    const lookup = action === 'resume' ? native.resume : action === 'managed Continue' ? native.continue : native.source;
    lookup.mockClear().mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    native.create.mockClear(); native.send.mockClear();
    const root = createRoot(document.createElement('div'));
    const activeThreadIdRef = { current: 't' };
    const openThreadWorkspace = vi.fn(), setRouteDirect = vi.fn(), setWorkspaceTabs = vi.fn();
    let commands!: ReturnType<typeof useAgentSessionCommands>;
    let navigation!: ReturnType<typeof useRepositoryUserNavigation>;
    let lifetime = 'account-a:sessions';
    function Probe() {
      const threads = [{ id: 't', repositoryId: 'r', worktreePath: '/tmp' }, { id: 'other', repositoryId: 'r' }] as Thread[];
      navigation = useRepositoryUserNavigation(threads, vi.fn(), lifetime);
      commands = useAgentSessionCommands({
        activeRepositoryId: 'r', activeThread: threads[0]!, activeThreadIdRef,
        recordThreadUse: navigation.recordThreadUse, captureExplicitThreadAction: navigation.captureExplicitThreadAction,
        createTerminalSessionId: () => 'slot', harnessReadyByConversation: { current: {} },
        terminalAgents: [{ id: 'terminal:codex', enabled: true, readiness: 'ready', displayName: 'Codex', icon: 'c', acceptsLaunchPrompt: true }],
        prefillTerminalAgentPrompt: vi.fn(), openThreadWorkspace,
        setRouteDirect, setWorkspaceTabs, workspaceTabs: { tabs: [], activeId: '' },
        workspaceTabsByThreadRef: { current: {} }, workspaceThreads: threads,
      }); return null;
    }
    try {
      await act(async () => root.render(<Probe />));
      const session = { id: 'resume' } as AgentSessionSummary;
      const pending = action === 'resume' ? commands.resumeAgentSession(session)
        : commands.continueAgentSession(session, action === 'managed Continue' ? 'chat:codex' : 'terminal:codex');
      await vi.waitFor(() => expect(lookup).toHaveBeenCalled());
      if (change === 'newer destination') await navigation.runExplicitThreadAction('other', () => { activeThreadIdRef.current = 'other'; });
      else if (change === 'account change') { lifetime = 'account-b:home'; await act(async () => root.render(<Probe />)); }
      else await act(async () => root.unmount());
      release(action === 'resume' ? { threadId: 't', ticketId: 'ticket', agentName: 'Codex', icon: 'codex' }
        : action === 'managed Continue' ? { kind: 'managed', harnessId: 'codex', ticketId: 'ticket', displayText: 'Continue' }
          : { continuationPrompt: 'Continue this task' });
      await expect(pending).resolves.toBe('working_copy_unavailable');
      expect(recordNavigation.mock.calls).toEqual(change === 'newer destination' ? [['r', 'other']] : []);
      expect(openThreadWorkspace).not.toHaveBeenCalled(); expect(setWorkspaceTabs).not.toHaveBeenCalled();
      expect(setRouteDirect).not.toHaveBeenCalled();
      expect(native.create).not.toHaveBeenCalled(); expect(native.send).not.toHaveBeenCalled();
    } finally { await act(async () => root.unmount()); }
  },
);
