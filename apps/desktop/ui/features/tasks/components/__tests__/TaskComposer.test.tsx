import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { TaskComposer, type TaskComposerProps } from '../TaskComposer.js';

const composer = vi.hoisted(() => vi.fn());
vi.mock('../../../conversations/composer/components/public.js', () => ({
  HarnessComposer: (props: unknown) => { composer(props); return null; },
}));

test('a docked task forwards repeated focus requests without changing its conversation', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  const root = createRoot(host);
  const props: TaskComposerProps = {
    accountId: 'account-a', scopeId: 'scope', layout: 'docked', reuseActiveConversation: true,
    activeTaskConversationId: 'task-chat', focusRequest: 1,
    draftContextId: 'task-chat', draftRequest: { id: 1, targetTabId: 'task-chat', text: 'Explore this project' },
    onDraftRequestHandled: vi.fn(),
    activeTaskSnapshot: undefined, activeTaskReady: undefined, activeTaskConversationState: undefined,
    storageStalled: false, onLoadModels: async () => [],
    onEnsureTaskSession: async () => { throw new Error('This presentation test must not create a session.'); },
    onSubmitText: vi.fn(), onInvokeCommand: vi.fn(), onInterrupt: vi.fn(), onOpenAgentSettings: vi.fn(),
  };
  try {
    await act(async () => root.render(<TaskComposer {...props} />));
    expect(composer.mock.lastCall?.[0]).toMatchObject({ focusRequest: 1, activeConversationId: 'task-chat' });
    expect(composer.mock.lastCall?.[0]).toMatchObject({
      draftContextId: 'task-chat', draftRequest: props.draftRequest, onDraftRequestHandled: props.onDraftRequestHandled,
    });
    await act(async () => root.render(<TaskComposer {...props} focusRequest={2} />));
    expect(composer.mock.lastCall?.[0]).toMatchObject({ focusRequest: 2, activeConversationId: 'task-chat' });
  } finally {
    await act(async () => root.unmount());
  }
});

test('a task forwards the Talk to Baymax button to its composer', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  const root = createRoot(host);
  const voice = { live: false, onToggle: vi.fn(), labels: { talk: 'Talk to Baymax', end: 'End Baymax call' } };
  try {
    await act(async () => root.render(
      <TaskComposer
        accountId="account-a" scopeId="scope" layout="docked" reuseActiveConversation={false}
        activeTaskConversationId={null} activeTaskSnapshot={undefined} activeTaskReady={undefined}
        activeTaskConversationState={undefined} storageStalled={false} onLoadModels={async () => []}
        onEnsureTaskSession={async () => { throw new Error('This test must not create a session.'); }}
        onSubmitText={vi.fn()} onInvokeCommand={vi.fn()} onInterrupt={vi.fn()} onOpenAgentSettings={vi.fn()}
        voice={voice}
      />,
    ));
    expect(composer.mock.lastCall?.[0]).toMatchObject({ voice });
  } finally {
    await act(async () => root.unmount());
  }
});
