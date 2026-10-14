import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { EMPTY_TURN_ACTIVITY } from '../../../../features/conversations/transcript/agent-turn/public.js';
import { ConsoleComposerSurface, type ConsoleComposerSurfaceProps } from '../ConsoleComposerSurface.js';

const taskComposer = vi.hoisted(() => vi.fn());
vi.mock('../../../../features/tasks/public.js', () => ({ TaskComposer: (props: unknown) => {
  taskComposer(props);
  return <div data-testid="task-composer" />;
} }));

test('a document request keeps its progress and actions while a task conversation is showing', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const open = vi.fn();
  const props = {
    active: true, dockRef: createRef(), dockInsets: { left: 0, right: 0 },
    sidebarOpen: false, showRight: false, voiceMode: false, hasTaskConversation: true, hasActiveThread: true,
    task: { scopeId: null, runtime: {} },
    voice: {},
    conversation: {
      focusRequest: 7,
      draftContextId: 'task-chat', draftRequest: { id: 1, targetTabId: 'task-chat', text: 'Explore this project' },
      onDraftRequestHandled: vi.fn(),
      operationStatus: {
        documentTitle: 'Essay.md', label: 'Completed', detail: 'Created “Essay”.', state: 'completed', activities: EMPTY_TURN_ACTIVITY,
        actions: [{ kind: 'open', label: 'Open document', onClick: open }], decision: null, onRespond: vi.fn(),
      },
    },
  } as unknown as ConsoleComposerSurfaceProps;
  try {
    await act(async () => root.render(<ConsoleComposerSurface {...props} />));
    expect(host.querySelector('[data-testid="task-composer"]')).not.toBeNull();
    expect(taskComposer.mock.lastCall?.[0].focusRequest).toBe(7);
    expect(taskComposer.mock.lastCall?.[0]).toMatchObject({
      draftContextId: 'task-chat', draftRequest: props.conversation.draftRequest,
      onDraftRequestHandled: props.conversation.onDraftRequestHandled,
    });
    expect(host.querySelector('[role="group"]')?.textContent).toContain('Completed');
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Open document"]')?.click());
    expect(open).toHaveBeenCalledOnce();
  } finally { await act(async () => root.unmount()); host.remove(); }
});
