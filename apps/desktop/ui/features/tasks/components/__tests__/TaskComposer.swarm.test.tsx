import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import type { HarnessComposerProps } from '../../../conversations/composer/model/contracts.js';
import { TaskComposer, type TaskComposerProps } from '../TaskComposer.js';

const composer = vi.hoisted(() => vi.fn());
const api = vi.hoisted(() => ({
  orchestrationGetSwarm: vi.fn(async () => ({ enabled: true })),
  orchestrationSetSwarm: vi.fn(async () => ({ enabled: true })),
}));
vi.mock('../../../orchestration/api/swarm.js', () => api);
vi.mock('../../../conversations/composer/components/public.js', () => ({
  HarnessComposer: (props: HarnessComposerProps) => { composer(props); return null; },
}));

test('Home holds the Swarm draft until its new session exists, and a task reads its own switch', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.createElement('div'));
  const props: TaskComposerProps = {
    accountId: 'account-a', scopeId: 'scope', layout: 'home', reuseActiveConversation: false,
    activeTaskConversationId: null, activeTaskSnapshot: undefined, activeTaskReady: undefined,
    activeTaskConversationState: undefined, storageStalled: false,
    onLoadModels: async () => [],
    onEnsureTaskSession: async () => { throw new Error('This test must not create a session.'); },
    onSubmitText: vi.fn(), onInvokeCommand: vi.fn(), onInterrupt: vi.fn(), onOpenAgentSettings: vi.fn(),
  };
  const current = (): HarnessComposerProps => composer.mock.lastCall![0];
  try {
    await act(async () => root.render(<TaskComposer {...props} />));
    expect(current().swarm?.enabled).toBe(false);
    await act(async () => current().swarm!.onChange(true));
    expect(current().swarm?.enabled).toBe(true);
    expect(api.orchestrationSetSwarm).not.toHaveBeenCalled();
    await act(async () => current().swarm!.applyToSession('new-chat'));
    expect(api.orchestrationSetSwarm).toHaveBeenCalledWith('new-chat', true);
    await act(async () => root.render(<TaskComposer {...props} layout="docked"
      reuseActiveConversation activeTaskConversationId="new-chat" />));
    expect(api.orchestrationGetSwarm).toHaveBeenCalledWith('new-chat');
    expect(current().swarm?.enabled).toBe(true);
  } finally {
    await act(async () => root.unmount());
  }
});
