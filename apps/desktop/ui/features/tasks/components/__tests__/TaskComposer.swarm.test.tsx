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

test('project Home holds the Swarm draft until its session exists, and a legacy task reads its own switch', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.createElement('div'));
  const props: TaskComposerProps = {
    accountId: 'account-a', layout: 'home', reuseActiveConversation: false,
    activeTaskConversationId: null, activeTaskSnapshot: undefined, activeTaskReady: undefined,
    activeTaskConversationState: undefined, storageStalled: false,
    onLoadModels: async () => [],
    onEnsureTaskSession: async () => { throw new Error('This test must not create a session.'); },
    onSubmitText: vi.fn(), onInvokeCommand: vi.fn(), onInterrupt: vi.fn(), onOpenAgentSettings: vi.fn(),
  };
  const project: NonNullable<TaskComposerProps['homeEntry']> = {
    options: [{ id: 'repo', name: 'Project' }],
    selectedRepositoryId: 'repo', selectedBotId: null, focusRequest: 0,
    agent: { harnessId: null, modelId: null },
    onChange: vi.fn(), onCapture: vi.fn(), workMode: 'free-flow', onWorkModeChange: vi.fn(),
    onAgentChange: vi.fn(), terminalAgents: [], onTerminalAgentChange: vi.fn(),
  };
  const current = (): HarnessComposerProps => composer.mock.lastCall![0];
  try {
    await act(async () => root.render(<TaskComposer {...props} homeEntry={project} />));
    expect(current().swarm?.enabled).toBe(false);
    await act(async () => current().swarm!.onChange(true));
    expect(current().swarm?.enabled).toBe(true);
    expect(api.orchestrationSetSwarm).not.toHaveBeenCalled();
    await act(async () => current().swarm!.applyToSession('new-chat'));
    expect(api.orchestrationSetSwarm).toHaveBeenCalledWith('new-chat', true);
    await act(async () => root.render(<TaskComposer {...props} layout="docked"
      reuseActiveConversation activeTaskConversationId="legacy-task" activeTaskPurpose={null} />));
    expect(api.orchestrationGetSwarm).toHaveBeenCalledWith('legacy-task');
    expect(current().swarm?.enabled).toBe(true);

    await act(async () => root.render(<TaskComposer {...props} layout="docked"
      reuseActiveConversation activeTaskConversationId="bot" activeTaskPurpose="personal" />));
    expect(api.orchestrationGetSwarm).not.toHaveBeenCalledWith('bot');
    expect(current().swarm).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
  }
});
