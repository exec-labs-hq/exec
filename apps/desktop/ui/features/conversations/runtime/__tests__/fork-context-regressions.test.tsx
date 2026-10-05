import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { WorkspaceTab } from '../../../../entities/workspace-tab/model/state.js';
import { useForkContinuation, type UseForkContinuationOptions } from '../useForkContinuation.js';

const lookup = vi.hoisted(() => vi.fn());
vi.mock('../../../../platform/tauri/harness/agent-sessions.js', () => ({ agentSessionGetSourcePath: lookup }));
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.resetAllMocks(); });

const source = { id: 'chat-a', kind: 'chat', threadId: 'a', sessionId: 'c', title: 'Task' } as WorkspaceTab;

it('does not place a captured fork into a different active worktree', async () => {
  let resolve!: (value: unknown) => void;
  lookup.mockImplementation(() => new Promise((r) => { resolve = r; }));
  const startNewHarnessChat = vi.fn(), setComposerContext = vi.fn(), notifyError = vi.fn();
  let fork!: ReturnType<typeof useForkContinuation>;
  const options = { activeRepositoryId: 'r', activeThreadId: 'a', startNewHarnessChat,
    setComposerContext, requestComposerFocus: vi.fn(), prefillTerminalAgentPrompt: vi.fn(), notifyError };
  function Probe({ options }: { options: UseForkContinuationOptions }): null { fork = useForkContinuation(options); return null; }
  await act(async () => root.render(<Probe options={options} />));
  let pending!: Promise<void>;
  act(() => { pending = fork.forkToManaged('codex', 'Codex', source); });
  await act(async () => root.render(<Probe options={{ ...options, activeThreadId: 'b' }} />));
  await act(async () => { resolve({ title: 'Task', continuationPrompt: 'Full history' }); await pending; });
  expect(startNewHarnessChat).not.toHaveBeenCalled();
  expect(setComposerContext).not.toHaveBeenCalled();
  expect(notifyError).toHaveBeenCalledOnce();
});

it('never creates a context-free fork when the source session is absent', async () => {
  const startNewHarnessChat = vi.fn(), prefillTerminalAgentPrompt = vi.fn(), notifyError = vi.fn();
  let fork!: ReturnType<typeof useForkContinuation>;
  function Probe(): null {
    fork = useForkContinuation({ activeRepositoryId: 'r', activeThreadId: 'a', startNewHarnessChat,
      prefillTerminalAgentPrompt, setComposerContext: vi.fn(), requestComposerFocus: vi.fn(), notifyError });
    return null;
  }
  await act(async () => root.render(<Probe />));
  await act(async () => {
    await fork.forkToManaged('codex', 'Codex', { ...source, sessionId: null } as WorkspaceTab);
    await fork.forkToTerminal({ id: 'codex', name: 'Codex', icon: 'codex' }, { ...source, sessionId: null } as WorkspaceTab);
  });
  expect(startNewHarnessChat).not.toHaveBeenCalled();
  expect(prefillTerminalAgentPrompt).not.toHaveBeenCalled();
  expect(notifyError).toHaveBeenCalledTimes(2);
});
