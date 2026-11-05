import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';

vi.mock('../../../../features/notifications/public.js', () => ({
  useNotificationOpener: () => vi.fn(), NotificationsPage: () => null,
}));
vi.mock('../../../../features/plans/public.js', () => ({ PlansPage: () => null }));
vi.mock('../../../../features/memory/public.js', () => ({ MemoryPage: () => null }));
vi.mock('../../../../features/library/public.js', () => ({ LibraryPage: () => null }));
vi.mock('../../model/pages.js', () => ({ PlaceholderPage: () => null }));
vi.mock('../ConsoleRouteContent.js', () => ({
  ConsoleRouteContent: ({ loops }: {
    loops: {
      onOpenThread: (thread: string) => void;
      onOpenWorkspace: (thread: string, conversation: string) => void;
    };
  }) => <>
    <button onClick={() => loops.onOpenWorkspace('loop-thread', 'loop-conversation')}>Open Loop workspace</button>
    <button onClick={() => loops.onOpenThread('loop-thread')}>Open Loop thread</button>
  </>,
}));

import { ConsoleFeatureRoutes } from '../ConsoleFeatureRoutes.js';

test('Loop Open workspace runs the explicit thread action around the underlying open', async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div'); const root = createRoot(host);
  const calls: string[] = [];
  const openThreadConversation = vi.fn((thread: string, conversation: string) => {
    calls.push(`open:${thread}:${conversation}`);
  });
  const runExplicitThreadAction = vi.fn(async (thread: string, action: () => unknown) => {
    calls.push(`explicit:${thread}`);
    await action();
  });
  const navigateExplicitly = vi.fn();
  const ports = {
    conversation: { route: null }, plans: {},
    root: { route: 'loops', routeState: { plansRoute: null }, homeDraft: {},
      currentUser: { id: 'user' }, workspace: { repositories: [], threads: [] } },
    shell: { navigate: vi.fn(), navigateExplicitly, runExplicitThreadAction },
    lifecycle: { openTaskConversation: vi.fn() },
    workspace: {}, library: {}, workspaceCommands: { openThreadConversation },
  };
  try {
    await act(async () => root.render(<ConsoleFeatureRoutes ports={ports as never} />));
    const [workspaceButton, threadButton] = [...host.querySelectorAll('button')];
    await act(async () => { workspaceButton?.click(); });
    expect(runExplicitThreadAction).toHaveBeenCalledTimes(1);
    expect(runExplicitThreadAction.mock.calls[0]?.[0]).toBe('loop-thread');
    expect(openThreadConversation.mock.calls).toEqual([['loop-thread', 'loop-conversation']]);
    expect(calls).toEqual(['explicit:loop-thread', 'open:loop-thread:loop-conversation']);
    await act(async () => { threadButton?.click(); });
    expect(navigateExplicitly.mock.calls).toEqual([['thread:loop-thread']]);
    expect(runExplicitThreadAction).toHaveBeenCalledTimes(1);
  } finally { await act(async () => root.unmount()); }
});
