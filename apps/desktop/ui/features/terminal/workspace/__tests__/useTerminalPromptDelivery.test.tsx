import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Thread } from '../../../../entities/workspace/model/workspace.js';
import type { WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';
import type { TerminalPromptAgent } from '../../model/prompt.js';
import { useTerminalPromptDelivery } from '../useTerminalPromptDelivery.js';

vi.mock('../../runtime/terminalPromptDelivery.js', () => ({ confirmTerminalLaunch: vi.fn(async () => {}) }));

describe('useTerminalPromptDelivery', () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.clearAllMocks();
  });

  const testAgent: TerminalPromptAgent = {
    id: 'claude',
    name: 'Claude',
    icon: 'claude',
    acceptsLaunchPrompt: false,
  };

  const projectA: Thread = {
    id: 'thread-project-a',
    repositoryId: 'repo-a',
    title: 'Project A',
    worktreePath: '/workspace/project-a',
  } as Thread;

  const projectB: Thread = {
    id: 'thread-project-b',
    repositoryId: 'repo-b',
    title: 'Project B',
    worktreePath: '/workspace/project-b',
  } as Thread;

  it('prefills prompt in targetThread when targetThreadId is specified even if activeThread has changed', async () => {
    const openFreshTerminalAgentTab = vi.fn().mockReturnValue({
      threadId: 'thread-project-a',
      slotId: 'slot-123',
    });
    const sendTerminalPrompt = vi.fn().mockResolvedValue(undefined);

    let deliveryHook!: ReturnType<typeof useTerminalPromptDelivery>;

    function TestComponent(): null {
      deliveryHook = useTerminalPromptDelivery({
        activeThread: projectB, // activeThread has switched to Project B
        threads: [projectA, projectB],
        navigate: vi.fn(),
        openTerminalAgentTab: vi.fn(),
        openFreshTerminalAgentTab,
        sendTerminalPrompt,
        workspaceTabs: { tabs: [], activeId: '' } as WorkspaceTabsState,
      });
      return null;
    }

    await act(async () => {
      root.render(<TestComponent />);
    });

    // Call prefill with targetThreadId pointing to Project A
    await act(async () => {
      await deliveryHook.prefillTerminalAgentPrompt(testAgent, 'Prompt for Project A', 'thread-project-a');
    });

    // Verify it opened a tab for Project A (not Project B!)
    expect(openFreshTerminalAgentTab).toHaveBeenCalledWith(projectA, testAgent);
    // Verify prompt was sent with submit: false
    expect(sendTerminalPrompt).toHaveBeenCalledWith(
      'thread-project-a',
      'slot-123',
      'Claude',
      'Prompt for Project A',
      false,
    );
  });

  it('falls back to activeThread when targetThreadId is omitted', async () => {
    const openFreshTerminalAgentTab = vi.fn().mockReturnValue({
      threadId: 'thread-project-b',
      slotId: 'slot-456',
    });
    const sendTerminalPrompt = vi.fn().mockResolvedValue(undefined);

    let deliveryHook!: ReturnType<typeof useTerminalPromptDelivery>;

    function TestComponent(): null {
      deliveryHook = useTerminalPromptDelivery({
        activeThread: projectB,
        threads: [projectA, projectB],
        navigate: vi.fn(),
        openTerminalAgentTab: vi.fn(),
        openFreshTerminalAgentTab,
        sendTerminalPrompt,
        workspaceTabs: { tabs: [], activeId: '' } as WorkspaceTabsState,
      });
      return null;
    }

    await act(async () => {
      root.render(<TestComponent />);
    });

    await act(async () => {
      await deliveryHook.prefillTerminalAgentPrompt(testAgent, 'Default prompt');
    });

    expect(openFreshTerminalAgentTab).toHaveBeenCalledWith(projectB, testAgent);
    expect(sendTerminalPrompt).toHaveBeenCalledWith(
      'thread-project-b',
      'slot-456',
      'Claude',
      'Default prompt',
      false,
    );
  });

  it('throws an error when no thread can be resolved', async () => {
    let deliveryHook!: ReturnType<typeof useTerminalPromptDelivery>;

    function TestComponent(): null {
      deliveryHook = useTerminalPromptDelivery({
        activeThread: null,
        threads: [],
        navigate: vi.fn(),
        openTerminalAgentTab: vi.fn(),
        openFreshTerminalAgentTab: vi.fn(),
        sendTerminalPrompt: vi.fn(),
        workspaceTabs: { tabs: [], activeId: '' } as WorkspaceTabsState,
      });
      return null;
    }

    await act(async () => {
      root.render(<TestComponent />);
    });

    await expect(
      deliveryHook.prefillTerminalAgentPrompt(testAgent, 'Prompt without thread', 'non-existent-thread'),
    ).rejects.toThrow('Open a Project before sending this to a terminal.');
  });

  it('starts Antigravity holding the fork prompt instead of racing PTY input', async () => {
    const agent = { id: 'terminal:curated:antigravity', name: 'Antigravity', icon: 'antigravity', acceptsLaunchPrompt: true };
    const openFreshTerminalAgentTab = vi.fn().mockReturnValue({ threadId: projectA.id, slotId: 'new-fork' });
    const sendTerminalPrompt = vi.fn().mockRejectedValue(new Error("Antigravity isn't running yet. Start it, then send this again."));
    let delivery!: ReturnType<typeof useTerminalPromptDelivery>;
    function Probe(): null {
      delivery = useTerminalPromptDelivery({
        activeThread: projectA, navigate: vi.fn(), openTerminalAgentTab: vi.fn(),
        openFreshTerminalAgentTab, sendTerminalPrompt, workspaceTabs: { tabs: [], activeId: '' },
      });
      return null;
    }
    await act(async () => root.render(<Probe />));
    await act(async () => delivery.prefillTerminalAgentPrompt(agent, 'Read the full prior transcript at /history.md'));
    expect(openFreshTerminalAgentTab).toHaveBeenCalledWith(projectA, agent, 'Read the full prior transcript at /history.md');
    expect(sendTerminalPrompt).not.toHaveBeenCalled();
  });

  it('types the prompt into a managed terminal that has no launch form (Pi)', async () => {
    const agent = { id: 'terminal:managed:pi', name: 'Pi', icon: 'pi', acceptsLaunchPrompt: false };
    const target = { threadId: projectA.id, slotId: 'pi-slot' };
    const openTerminalAgentTab = vi.fn(() => target);
    const sendTerminalPrompt = vi.fn(async () => {});
    let delivery!: ReturnType<typeof useTerminalPromptDelivery>;
    function Probe(): null {
      delivery = useTerminalPromptDelivery({
        activeThread: projectA, navigate: vi.fn(), openTerminalAgentTab,
        openFreshTerminalAgentTab: vi.fn(), sendTerminalPrompt, workspaceTabs: { tabs: [], activeId: '' },
      });
      return null;
    }
    await act(async () => root.render(<Probe />));
    await delivery.submitTerminalAgentPrompt(agent, 'Say hi');
    expect(openTerminalAgentTab).toHaveBeenCalledExactlyOnceWith(projectA, agent);
    expect(sendTerminalPrompt).toHaveBeenCalledExactlyOnceWith(target.threadId, target.slotId, 'Pi', 'Say hi');
  });

  it.each([
    ['! quoted text', true], ['/ quoted text', true], ['- quoted text', true],
    ['A prompt while the CLI repaints', false], ['A prompt during first-run setup', false],
  ])('types %s into a managed terminal when the launch form cannot carry it', async (prompt, acceptsLaunchPrompt) => {
    const agent = { id: 'terminal:managed:codex', name: 'Codex', icon: 'codex', acceptsLaunchPrompt };
    const target = { threadId: projectA.id, slotId: 'startup' };
    const openTerminalAgentTab = vi.fn(() => target);
    const openFreshTerminalAgentTab = vi.fn(() => target);
    const sendTerminalPrompt = vi.fn(async () => {});
    const thread = { ...projectA, state: 'active' as const };
    let delivery!: ReturnType<typeof useTerminalPromptDelivery>;
    function Probe(): null {
      delivery = useTerminalPromptDelivery({
        activeThread: thread, navigate: vi.fn(), openTerminalAgentTab, openFreshTerminalAgentTab,
        sendTerminalPrompt, workspaceTabs: { tabs: [], activeId: '' },
      });
      return null;
    }
    await act(async () => root.render(<Probe />));
    await delivery.submitTerminalAgentPrompt(agent, prompt);
    await delivery.prefillTerminalAgentPrompt(agent, prompt, thread.id, true);
    expect(sendTerminalPrompt).toHaveBeenNthCalledWith(1, thread.id, 'startup', 'Codex', prompt);
    expect(sendTerminalPrompt).toHaveBeenNthCalledWith(2, thread.id, 'startup', 'Codex', prompt, true);
  });

  it('launches a supported managed prompt once, then types follow-ups into the running terminal', async () => {
    const agent = { id: 'terminal:managed:copilot', name: 'Copilot', icon: 'copilot', acceptsLaunchPrompt: true };
    const target = { threadId: projectA.id, slotId: 'terminal' };
    const openTerminalAgentTab = vi.fn(() => target);
    const sendTerminalPrompt = vi.fn(async () => {});
    let delivery!: ReturnType<typeof useTerminalPromptDelivery>;
    function Probe({ existing = false }: { existing?: boolean }): null {
      delivery = useTerminalPromptDelivery({
        activeThread: projectA, navigate: vi.fn(), openTerminalAgentTab,
        openFreshTerminalAgentTab: vi.fn(), sendTerminalPrompt, workspaceTabs: {
          activeId: '', tabs: existing ? [{ kind: 'terminal', ...target,
            launch: { kind: 'agent', agentId: agent.id, agentName: agent.name, icon: agent.icon },
          } as WorkspaceTabsState['tabs'][number]] : [],
        },
      });
      return null;
    }
    await act(async () => root.render(<Probe />));
    await delivery.submitTerminalAgentPrompt(agent, 'Review the draft');
    expect(openTerminalAgentTab).toHaveBeenCalledExactlyOnceWith(projectA, agent, 'Review the draft');
    expect(sendTerminalPrompt).not.toHaveBeenCalled();
    await act(async () => root.render(<Probe existing />));
    await delivery.submitTerminalTabPrompt({ ...target, agentName: agent.name }, 'Retry');
    expect(sendTerminalPrompt).toHaveBeenCalledExactlyOnceWith(target.threadId, target.slotId, 'Copilot', 'Retry');
  });

});
