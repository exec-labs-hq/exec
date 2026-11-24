import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onToastDispatchedForTest } from '../../../../components/toast.js';
import type { ChatWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import {
  useForkContinuation,
  type UseForkContinuationOptions,
  type UseForkContinuationResult,
} from '../useForkContinuation.js';

const mocks = vi.hoisted(() => ({
  agentSessionGetSourcePath: vi.fn(),
}));

vi.mock('../../../../platform/tauri/harness/agent-sessions.js', () => ({
  agentSessionGetSourcePath: mocks.agentSessionGetSourcePath,
}));

function createChatTab(overrides: Partial<ChatWorkspaceTab> = {}): ChatWorkspaceTab {
  return {
    id: 'tab-1',
    kind: 'chat',
    title: 'Original Chat',
    sessionId: 'session_123',
    threadId: 'thread_1',
    harnessId: 'claude_code',
    selectedModelId: null,
    ...overrides,
  };
}

describe('useForkContinuation', () => {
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

  async function renderHook(options: UseForkContinuationOptions): Promise<UseForkContinuationResult> {
    let result!: UseForkContinuationResult;
    function TestComponent() {
      result = useForkContinuation(options);
      return null;
    }
    await act(async () => {
      root.render(<TestComponent />);
    });
    return result;
  }

  it('forks to managed agent with native outcome, passing captured threadId and attaching chip', async () => {
    mocks.agentSessionGetSourcePath.mockResolvedValueOnce({
      sessionId: 'session_123',
      title: 'Fix proxy issue',
      providerId: 'claude_code',
      sourcePath: '/path/to/session.json',
      recordedCwd: '/repo',
      continuationPrompt: 'Authoritative continuation prompt from daemon',
    });

    const startNewHarnessChat = vi.fn();
    const setComposerContext = vi.fn();
    const requestComposerFocus = vi.fn();
    const prefillTerminalAgentPrompt = vi.fn();

    const { forkToManaged } = await renderHook({
      activeRepositoryId: 'repo_1',
      activeThreadId: 'thread_1',
      startNewHarnessChat,
      setComposerContext,
      requestComposerFocus,
      prefillTerminalAgentPrompt,
    });

    const sourceTab = createChatTab({
      sessionId: 'session_123',
      title: 'Original Chat',
    });

    await act(async () => {
      await forkToManaged('codex', 'Codex', sourceTab);
    });

    expect(mocks.agentSessionGetSourcePath).toHaveBeenCalledWith('repo_1', 'session_123', 'thread_1');
    expect(startNewHarnessChat).toHaveBeenCalledWith('codex', null, 'thread_1');
    expect(setComposerContext).toHaveBeenCalledTimes(1);

    const chips = setComposerContext.mock.calls[0]?.[0] ?? [];
    expect(chips).toHaveLength(1);
    expect(chips[0].label).toBe('Session: Fix proxy issue');
    expect(chips[0].text).toBe('Authoritative continuation prompt from daemon');
    expect(chips[0].detail).toBe('/path/to/session.json');
    expect(chips[0].id).toMatch(/^continuation:[0-9a-f-]+/);
    expect(requestComposerFocus).toHaveBeenCalledTimes(1);
  });

  it('reports a failed lookup instead of forking with a generic prompt', async () => {
    mocks.agentSessionGetSourcePath.mockRejectedValueOnce(new Error('Daemon unavailable'));

    const startNewHarnessChat = vi.fn();
    const setComposerContext = vi.fn();
    const prefillTerminalAgentPrompt = vi.fn();
    const notifyError = vi.fn();

    const { forkToManaged, forkToTerminal } = await renderHook({
      activeRepositoryId: 'repo_1',
      activeThreadId: 'thread_1',
      startNewHarnessChat,
      setComposerContext,
      requestComposerFocus: vi.fn(),
      prefillTerminalAgentPrompt,
      notifyError,
    });
    const sourceTab = createChatTab({ sessionId: 'session_456', title: 'Legacy Investigation Tab' });

    await act(async () => {
      await forkToManaged('pi', 'Pi', sourceTab);
    });
    mocks.agentSessionGetSourcePath.mockRejectedValueOnce(new Error('Daemon unavailable'));
    await act(async () => {
      await forkToTerminal({ id: 'codex' } as never, sourceTab);
    });

    expect(startNewHarnessChat).not.toHaveBeenCalled();
    expect(setComposerContext).not.toHaveBeenCalled();
    expect(prefillTerminalAgentPrompt).not.toHaveBeenCalled();
    expect(notifyError).toHaveBeenCalledTimes(2);
  });

  it('forks to terminal agent by prefilling prompt via PTY', async () => {
    mocks.agentSessionGetSourcePath.mockResolvedValueOnce({
      sessionId: 'session_789',
      title: 'Refactor DB',
      continuationPrompt: 'Daemon terminal continuation prompt',
    });

    const prefillTerminalAgentPrompt = vi.fn().mockResolvedValue(undefined);

    const { forkToTerminal } = await renderHook({
      activeRepositoryId: 'repo_1',
      activeThreadId: 'thread_1',
      startNewHarnessChat: vi.fn(),
      setComposerContext: vi.fn(),
      requestComposerFocus: vi.fn(),
      prefillTerminalAgentPrompt,
    });

    const sourceTab = createChatTab({
      sessionId: 'session_789',
      title: 'DB Chat',
    });

    const terminalAgent = {
      id: 'claude',
      name: 'Claude',
      icon: 'claude',
      acceptsLaunchPrompt: true,
    };

    await act(async () => {
      await forkToTerminal(terminalAgent, sourceTab);
    });

    expect(prefillTerminalAgentPrompt).toHaveBeenCalledWith(
      terminalAgent,
      'Daemon terminal continuation prompt',
      'thread_1',
    );
  });

  it('surfaces safe fallback copy and toast without leaking raw error.message when prefill fails', async () => {
    mocks.agentSessionGetSourcePath.mockResolvedValueOnce({ continuationPrompt: 'Full session history' });
    const prefillTerminalAgentPrompt = vi.fn().mockRejectedValue(new Error('Terminal launch failed: /secret/pty'));
    const notifyError = vi.fn();
    const toasts: Array<{ body: string; uniqueID: string }> = [];
    const unsubscribe = onToastDispatchedForTest((event) => toasts.push(event));

    const { forkToTerminal } = await renderHook({
      activeRepositoryId: 'repo_1',
      activeThreadId: 'thread_1',
      startNewHarnessChat: vi.fn(),
      setComposerContext: vi.fn(),
      requestComposerFocus: vi.fn(),
      prefillTerminalAgentPrompt,
      notifyError,
    });

    const sourceTab = createChatTab();
    await act(async () => {
      await forkToTerminal({ id: 'codex', name: 'Codex', icon: 'codex' }, sourceTab);
    });
    unsubscribe();

    expect(notifyError).toHaveBeenCalledWith("Couldn't start Codex terminal. Try again.");
    expect(notifyError).not.toHaveBeenCalledWith(expect.stringContaining('/secret/pty'));
    expect(toasts).toEqual([{
      type: 'error',
      body: "Couldn't start Codex terminal. Try again.",
      uniqueID: 'fork:terminal',
    }]);
  });

  it('captures initial threadId synchronously so forkToTerminal passes targetThreadId', async () => {
    let resolveLookup!: (val: unknown) => void;
    mocks.agentSessionGetSourcePath.mockImplementation(
      () => new Promise((res) => { resolveLookup = res; }),
    );

    const prefillTerminalAgentPrompt = vi.fn().mockResolvedValue(undefined);

    const { forkToTerminal } = await renderHook({
      activeRepositoryId: 'repo_captured',
      activeThreadId: 'thread_captured',
      startNewHarnessChat: vi.fn(),
      setComposerContext: vi.fn(),
      requestComposerFocus: vi.fn(),
      prefillTerminalAgentPrompt,
    });

    const sourceTab = createChatTab({
      sessionId: 'session_async',
      title: 'Async Lookup Chat',
    });

    const terminalAgent = {
      id: 'claude',
      name: 'Claude',
      icon: 'claude',
      acceptsLaunchPrompt: true,
    };

    let forkPromise!: Promise<void>;
    act(() => {
      forkPromise = forkToTerminal(terminalAgent, sourceTab);
    });

    await act(async () => {
      resolveLookup({
        sessionId: 'session_async',
        title: 'Resolved Title',
        continuationPrompt: 'Resolved terminal prompt',
      });
      await forkPromise;
    });

    expect(prefillTerminalAgentPrompt).toHaveBeenCalledWith(
      terminalAgent,
      'Resolved terminal prompt',
      'thread_captured',
    );
  });
});
