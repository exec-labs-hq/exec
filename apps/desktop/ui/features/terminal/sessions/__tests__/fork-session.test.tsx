import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useAgentSessionCommands } from '../useAgentSessionCommands.js';
import type { AgentSessionSummary } from '../../../../entities/agent-session/model/contracts.js';
import type { Thread } from '../../../../entities/workspace/model/workspace.js';

const native = vi.hoisted(() => ({ continue: vi.fn(), source: vi.fn(), resume: vi.fn(), create: vi.fn(), send: vi.fn() }));
vi.mock('../../../../platform/tauri/harness/agent-sessions.js', () => ({ agentSessionContinue: native.continue, agentSessionGetSourcePath: native.source, agentSessionResume: native.resume }));
vi.mock('../../../../platform/tauri/harness/sessions.js', () => ({ createHarnessSession: native.create, sendHarnessText: native.send }));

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
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  const agent = { id: 'terminal:curated:antigravity', enabled: true, readiness: 'ready' as const, displayName: 'Antigravity', icon: 'antigravity', acceptsLaunchPrompt: true };
  let commands!: ReturnType<typeof useAgentSessionCommands>;
  function Probe(): null {
    commands = useAgentSessionCommands({
      activeRepositoryId: 'r', activeThread: { id: 't', repositoryId: 'r' } as Thread, activeThreadIdRef: { current: 't' },
      createTerminalSessionId: () => 'slot', harnessReadyByConversation: { current: {} },
      openThreadWorkspace: vi.fn(),
      terminalAgents: [agent], prefillTerminalAgentPrompt,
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
