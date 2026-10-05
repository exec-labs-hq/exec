import { useEffect, useState, type JSX } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Thread } from '../../../../entities/workspace/model/workspace.js';
import type { ChatWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import type { WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';
import { useTerminalPromptDelivery, type TerminalPromptAgent } from '../../../terminal/public.js';
import { useForkContinuation } from '../useForkContinuation.js';

const mocks = vi.hoisted(() => ({
  agentSessionGetSourcePath: vi.fn(),
}));

vi.mock('../../../../platform/tauri/harness/agent-sessions.js', () => ({
  agentSessionGetSourcePath: mocks.agentSessionGetSourcePath,
}));

interface TerminalIntegrationHarnessProps {
  initialThread: Thread;
  allThreads: Thread[];
  initialSourceTab: ChatWorkspaceTab;
  onReady?: (actions: {
    forkTerminal: () => Promise<void>;
    switchThread: () => void;
  }) => void;
  onTerminalOpened?: (info: { thread: Pick<Thread, 'id' | 'worktreePath'>; prompt?: string }) => void;
}

function TerminalIntegrationHarness({
  initialThread,
  allThreads,
  initialSourceTab,
  onReady,
  onTerminalOpened,
}: TerminalIntegrationHarnessProps): JSX.Element {
  const [activeThread, setActiveThread] = useState<Thread>(initialThread);
  const [workspaceTabs, setWorkspaceTabs] = useState<WorkspaceTabsState>({
    tabs: [initialSourceTab],
    activeId: initialSourceTab.id,
  });

  const { prefillTerminalAgentPrompt } = useTerminalPromptDelivery({
    activeThread,
    threads: allThreads,
    navigate: vi.fn(),
    openTerminalAgentTab: vi.fn(),
    openFreshTerminalAgentTab: (thread, agent, prompt) => {
      onTerminalOpened?.({ thread, prompt });
      const slotId = `slot-${thread.id}`;
      return { threadId: thread.id, slotId };
    },
    sendTerminalPrompt: vi.fn().mockResolvedValue(undefined),
    workspaceTabs,
  });

  const { forkToTerminal } = useForkContinuation({
    activeRepositoryId: activeThread.repositoryId,
    activeThreadId: activeThread.id,
    startNewHarnessChat: vi.fn(),
    setComposerContext: vi.fn(),
    requestComposerFocus: vi.fn(),
    prefillTerminalAgentPrompt,
  });

  const activeTab = workspaceTabs.tabs.find((t) => t.id === workspaceTabs.activeId) as ChatWorkspaceTab;
  const terminalAgent: TerminalPromptAgent = {
    id: 'claude',
    name: 'Claude',
    icon: 'claude',
    acceptsLaunchPrompt: true,
  };

  useEffect(() => {
    onReady?.({
      forkTerminal: () => forkToTerminal(terminalAgent, activeTab),
      switchThread: () => {
        const other = allThreads.find((t) => t.id !== initialThread.id);
        if (other) setActiveThread(other);
      },
    });
  }, [onReady, forkToTerminal, activeTab, allThreads, initialThread.id]);

  return <div data-testid="active-thread">{activeThread.id}</div>;
}

describe('useForkContinuation Terminal Integration', () => {
  let host: HTMLDivElement;
  let root: Root;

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

  it('prevents project drift when active thread switches during async native lookup in forkToTerminal', async () => {
    let resolveLookup!: (val: unknown) => void;
    mocks.agentSessionGetSourcePath.mockImplementation(
      () =>
        new Promise((res) => {
          resolveLookup = res;
        }),
    );

    const capturedThread: Thread = {
      id: 'thread-captured',
      repositoryId: 'repo-captured',
      title: 'Captured Branch',
      worktreePath: '/worktree/captured',
    } as Thread;

    const otherThread: Thread = {
      id: 'thread-other',
      repositoryId: 'repo-other',
      title: 'Other Branch',
      worktreePath: '/worktree/other',
    } as Thread;

    const sourceTab: ChatWorkspaceTab = {
      id: 'source-tab-1',
      kind: 'chat',
      title: 'Original Source Chat',
      sessionId: 'session_terminal_fork',
      threadId: 'thread-captured',
      harnessId: 'claude_code',
      selectedModelId: null,
    };

    let actions!: { forkTerminal: () => Promise<void>; switchThread: () => void };
    const openedTerminals: Array<{ thread: Pick<Thread, 'id' | 'worktreePath'>; prompt?: string }> = [];

    await act(async () => {
      root.render(
        <TerminalIntegrationHarness
          initialThread={capturedThread}
          allThreads={[capturedThread, otherThread]}
          initialSourceTab={sourceTab}
          onReady={(a) => {
            actions = a;
          }}
          onTerminalOpened={(info) => {
            openedTerminals.push(info);
          }}
        />,
      );
    });

    // 1. User clicks "Fork to Terminal" while in capturedThread
    let forkPromise!: Promise<void>;
    act(() => {
      forkPromise = actions.forkTerminal();
    });

    // 2. User switches to otherThread while native lookup is still in flight
    await act(async () => {
      actions.switchThread();
    });

    // 3. Native lookup completes
    await act(async () => {
      resolveLookup({
        sessionId: 'session_terminal_fork',
        title: 'Original Source Chat',
        continuationPrompt: 'Continue terminal work in captured thread',
      });
      await forkPromise;
    });

    // A tab cannot be inserted into whichever worktree happens to be visible.
    expect(openedTerminals).toHaveLength(0);
  });
});
