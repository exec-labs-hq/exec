import { useEffect, useState, type JSX } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Thread } from '../../../../entities/workspace/model/workspace.js';
import type { ChatWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import type { WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';
import type { ComposerContextItem } from '../../composer/context/public.js';
import { useHarnessRecoveryCommands } from '../../workspace/useHarnessRecoveryCommands.js';
import { useForkContinuation } from '../useForkContinuation.js';

const mocks = vi.hoisted(() => ({
  agentSessionGetSourcePath: vi.fn(),
}));

vi.mock('../../../../platform/tauri/harness/agent-sessions.js', () => ({
  agentSessionGetSourcePath: mocks.agentSessionGetSourcePath,
}));

interface InspectedState {
  activeTabId: string;
  tabs: WorkspaceTabsState['tabs'];
  contextItems: ComposerContextItem[];
}

interface IntegrationHarnessProps {
  initialThread: Thread;
  initialSourceTab: ChatWorkspaceTab;
  onReady?: (actions: {
    fork: () => Promise<void>;
    switchThread: () => void;
  }) => void;
  onStateInspected?: (state: InspectedState) => void;
}

function IntegrationHarness({
  initialThread,
  initialSourceTab,
  onReady,
  onStateInspected,
}: IntegrationHarnessProps): JSX.Element {
  const [activeThread, setActiveThread] = useState<Thread>(initialThread);
  const [workspaceTabs, setWorkspaceTabs] = useState<WorkspaceTabsState>({
    tabs: [initialSourceTab],
    activeId: initialSourceTab.id,
  });
  const [composerContext, setComposerContext] = useState<ComposerContextItem[]>([]);
  const [route, setRoute] = useState('live');

  const { startNewHarnessChat } = useHarnessRecoveryCommands({
    activeThread,
    setRouteDirect: setRoute,
    setWorkspaceTabs,
  });

  const { forkToManaged } = useForkContinuation({
    activeRepositoryId: activeThread.repositoryId,
    activeThreadId: activeThread.id,
    startNewHarnessChat,
    setComposerContext,
    requestComposerFocus: () => {},
    prefillTerminalAgentPrompt: async () => {},
  });

  const activeTab = workspaceTabs.tabs.find((t) => t.id === workspaceTabs.activeId) as ChatWorkspaceTab;

  useEffect(() => {
    onReady?.({
      fork: () => forkToManaged('codex', 'Codex', activeTab),
      switchThread: () => setActiveThread({ id: 'thread-other', repositoryId: 'repo-other', title: 'Other Thread' } as Thread),
    });
  }, [onReady, forkToManaged, activeTab]);

  onStateInspected?.({
    activeTabId: workspaceTabs.activeId,
    tabs: workspaceTabs.tabs,
    contextItems: composerContext,
  });

  return (
    <div>
      <div data-testid="active-tab">{workspaceTabs.activeId}</div>
      <div data-testid="route">{route}</div>
    </div>
  );
}

describe('useForkContinuation Integration', () => {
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

  it('switches tabs to new harness chat and preserves continuation chip on the new active tab', async () => {
    mocks.agentSessionGetSourcePath.mockImplementation(async () => {
      return {
        sessionId: 'session_original',
        title: 'Original Fix',
        providerId: 'claude_code',
        sourcePath: '/path/to/transcript.jsonl',
        continuationPrompt: 'Rich continuation prompt',
      };
    });

    const initialThread: Thread = {
      id: 'thread-1',
      repositoryId: 'repo-1',
      title: 'Main Branch',
    } as Thread;

    const initialSourceTab: ChatWorkspaceTab = {
      id: 'source-tab-id',
      kind: 'chat',
      title: 'Original Fix',
      sessionId: 'session_original',
      threadId: 'thread-1',
      harnessId: 'claude_code',
      selectedModelId: null,
    };

    let latestState!: InspectedState;
    let actions!: { fork: () => Promise<void>; switchThread: () => void };

    await act(async () => {
      root.render(
        <IntegrationHarness
          initialThread={initialThread}
          initialSourceTab={initialSourceTab}
          onReady={(a) => {
            actions = a;
          }}
          onStateInspected={(s) => {
            latestState = s;
          }}
        />,
      );
    });

    expect(latestState.activeTabId).toBe('source-tab-id');
    expect(latestState.contextItems).toHaveLength(0);

    await act(async () => {
      await actions.fork();
    });

    // Verify tab switched away from source tab
    expect(latestState.activeTabId).not.toBe('source-tab-id');
    expect(latestState.tabs).toHaveLength(2);

    const newTab = latestState.tabs.find((t) => t.id === latestState.activeTabId) as ChatWorkspaceTab;
    expect(newTab).toBeTruthy();
    expect(newTab.harnessId).toBe('codex');
    expect(newTab.threadId).toBe('thread-1');

    // Verify context chip is attached and reflects continuation context
    expect(latestState.contextItems).toHaveLength(1);
    expect(latestState.contextItems[0]?.label).toBe('Session: Original Fix');
    expect(latestState.contextItems[0]?.text).toBe('Rich continuation prompt');
    expect(latestState.contextItems[0]?.detail).toBe('/path/to/transcript.jsonl');
  });

  it('prevents project drift when thread switches during native lookup', async () => {
    let resolveLookup!: (val: unknown) => void;
    mocks.agentSessionGetSourcePath.mockImplementation(
      () =>
        new Promise((res) => {
          resolveLookup = res;
        }),
    );

    const initialThread: Thread = {
      id: 'thread-captured',
      repositoryId: 'repo-captured',
      title: 'Captured Thread',
    } as Thread;

    const initialSourceTab: ChatWorkspaceTab = {
      id: 'source-tab-slow',
      kind: 'chat',
      title: 'Slow Chat',
      sessionId: 'session_slow',
      threadId: 'thread-captured',
      harnessId: 'claude_code',
      selectedModelId: null,
    };

    let latestState!: InspectedState;
    let actions!: { fork: () => Promise<void>; switchThread: () => void };

    await act(async () => {
      root.render(
        <IntegrationHarness
          initialThread={initialThread}
          initialSourceTab={initialSourceTab}
          onReady={(a) => {
            actions = a;
          }}
          onStateInspected={(s) => {
            latestState = s;
          }}
        />,
      );
    });

    // Start fork (pending on promise)
    let forkPromise!: Promise<void>;
    act(() => {
      forkPromise = actions.fork();
    });

    // Simulate switching active thread in the UI while lookup is in flight
    await act(async () => {
      actions.switchThread();
    });

    // Now resolve the lookup
    await act(async () => {
      resolveLookup({
        sessionId: 'session_slow',
        title: 'Slow Lookup Session',
        providerId: 'claude_code',
        continuationPrompt: 'Prompt for original thread',
      });
      await forkPromise;
    });

    expect(latestState.tabs).toHaveLength(1);
    expect(latestState.activeTabId).toBe('source-tab-slow');
    expect(latestState.contextItems).toHaveLength(0);
  });
});
