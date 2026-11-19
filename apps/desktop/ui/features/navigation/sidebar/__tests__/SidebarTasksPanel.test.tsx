import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { SidebarTasksPanel } from '../SidebarTasksPanel.js';
import type { TaskSummary } from '../../../../entities/harness/model/tasks.js';

vi.mock('@astryxdesign/core/Icon', () => ({
  Icon: ({ size }: { size?: string }) => <span data-icon={size ?? 'default'} />,
}));
vi.mock('@astryxdesign/core/Tooltip', () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => children,
}));

test('the empty Bots panel opens bot setup and retires its empty action after a bot exists', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const onNavigate = vi.fn();
  const onCreateBot = vi.fn();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);

  const render = (tasks: TaskSummary[]) => act(async () => root.render(
    <SidebarTasksPanel
      activeTaskConversationId={null}
      onNavigate={onNavigate}
      onCreateBot={onCreateBot}
      onOpenTask={vi.fn()}
      onArchiveTask={vi.fn()}
      onLoadMoreTasks={vi.fn()}
      panels={{ repositoriesCollapsed: false, tasksCollapsed: false }}
      setPanels={vi.fn()}
      taskState={{ scopeId: null, tasks, nextCursor: null }}
    />,
  ));

  try {
    await render([]);
    const emptyAction = host.querySelector<HTMLButtonElement>('[aria-label="Create bot"]');
    expect(emptyAction).not.toBeNull();
    expect(emptyAction!.textContent).toContain('New bot');
    expect(emptyAction!.textContent).toContain('Give your bot a name and a purpose');
    expect(emptyAction!.querySelector('kbd')).toBeNull();

    await act(async () => emptyAction!.click());
    expect(onCreateBot).toHaveBeenCalledOnce();
    expect(onNavigate).not.toHaveBeenCalled();

    await render([{ conversationId: 'task-1', scopeId: 'scope-1', title: 'First task', purpose: 'personal', harnessDisplayName: 'codex', modelDisplayName: 'gpt', state: 'idle', updatedAt: 1 }]);
    expect(host.querySelector('[aria-label="Create bot"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
