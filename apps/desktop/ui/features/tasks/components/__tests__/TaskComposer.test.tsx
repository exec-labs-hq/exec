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
    expect(composer.mock.lastCall?.[0].swarm, 'bots do not expose or apply Swarm settings').toBeUndefined();
    expect(composer.mock.lastCall?.[0]).toMatchObject({
      draftContextId: 'task-chat', draftRequest: props.draftRequest, onDraftRequestHandled: props.onDraftRequestHandled,
    });
    await act(async () => root.render(<TaskComposer {...props} focusRequest={2} />));
    expect(composer.mock.lastCall?.[0]).toMatchObject({ focusRequest: 2, activeConversationId: 'task-chat' });
  } finally {
    await act(async () => root.unmount());
  }
});

test('a task forwards the Start voice button to its composer', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  const root = createRoot(host);
  const voice = { live: false, onToggle: vi.fn(), labels: { talk: 'Start voice', end: 'End call' } };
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

test('a task composer takes the send requests that interactive views make', async () => {
  // Without this the request waited in the dock and expired: a task chat's view could not send.
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  const root = createRoot(host);
  const submitRequest = { id: 3, text: 'Quote for 12 seats', keepDraft: true };
  const onSubmitRequestHandled = vi.fn();
  try {
    await act(async () => root.render(
      <TaskComposer
        accountId="account-a" scopeId="scope" layout="docked" reuseActiveConversation
        activeTaskConversationId="task-chat" activeTaskSnapshot={undefined} activeTaskReady={undefined}
        activeTaskConversationState={undefined} storageStalled={false} onLoadModels={async () => []}
        onEnsureTaskSession={async () => { throw new Error('This test must not create a session.'); }}
        onSubmitText={vi.fn()} onInvokeCommand={vi.fn()} onInterrupt={vi.fn()} onOpenAgentSettings={vi.fn()}
        submitRequest={submitRequest} onSubmitRequestHandled={onSubmitRequestHandled}
      />,
    ));
    expect(composer.mock.lastCall?.[0]).toMatchObject({ submitRequest, onSubmitRequestHandled });
  } finally {
    await act(async () => root.unmount());
  }
});
