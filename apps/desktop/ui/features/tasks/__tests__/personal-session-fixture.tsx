import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import type { SessionReadyResult } from '../../../../../../packages/core/src/harness-host/protocol.js';
import type { HarnessConversationSnapshot } from '../../../entities/harness/model/conversation.js';
import { useTaskHarnessSession } from '../runtime/useTaskHarnessSession.js';

export const makeReady = (id = 'personal-chat'): SessionReadyResult => ({
  op: 'session.ready', reused: false,
  binding: { sessionId: id, threadId: 'personal-thread', harnessId: 'pi',
    nativeSessionId: 'native-chat', modelId: null, worktreePath: '/tasks/personal-thread',
    adapterVersion: 'pi-test', bindingGeneration: 1, phase: 'ready' },
  capabilities: { authentication: 'api_key', modelSelection: 'new_session', commandDiscovery: 'none',
    executableCommands: false, approvals: 'none', persistentSessions: true, interrupt: true,
    questions: true, pluginsOrExtensions: true, terminalAssistantContract: 'required', nativeReconciliation: 'session_file' },
  models: [], commands: [],
});

export const snapshot = (id: string) => ({ binding: { id }, items: [], turns: [], tasks: [] }) as unknown as HarnessConversationSnapshot;
export const request = { conversationId: null, harnessId: 'pi', modelId: null };
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

export async function mountSession() {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const root = createRoot(document.createElement('div'));
  let session!: ReturnType<typeof useTaskHarnessSession>;
  const pending = { current: null as SessionReadyResult | null };
  const cache = { current: {} as Record<string, SessionReadyResult> };
  let intent = 0;
  const options = {
    userId: 'account-a', navigationKey: 'home',
    captureNavigation: () => { const ticket = ++intent; return { current: () => ticket === intent }; },
    activeTaskConversationId: null as string | null, activeTaskPurpose: null as 'personal' | null,
    activeTaskConversationRef: { current: null as string | null },
    activeTaskReady: undefined as SessionReadyResult | undefined, activeTaskSnapshot: undefined,
    harnessReadyByConversation: cache,
    refreshTasks: vi.fn(async () => undefined), resumeManagedConversation: vi.fn(),
    setActiveTaskConversationId: vi.fn(), setActiveThreadId: vi.fn(),
    setRestoredConversationSnapshots: vi.fn(), setRouteDirect: vi.fn(), setTaskWorkspaceError: vi.fn(),
    taskPendingReadyRef: pending,
  };
  function Probe() { session = useTaskHarnessSession(options); return null; }
  const render = async () => { await act(async () => root.render(<Probe />)); };
  await render();
  return {
    get session() { return session; }, options, cache, pending, render,
    supersede: () => { intent += 1; },
    unmount: async () => { await act(async () => root.unmount()); },
  };
}
