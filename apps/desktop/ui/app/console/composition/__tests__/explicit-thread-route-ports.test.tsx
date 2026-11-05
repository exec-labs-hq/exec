import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';

vi.mock('../../../../features/notifications/public.js', () => ({
  useNotificationOpener: () => vi.fn(), NotificationsPage: () => null,
}));
vi.mock('../../../../features/plans/public.js', () => ({
  PlansPage: ({ onOpenChat }: { onOpenChat: (thread: string) => void }) =>
    <button onClick={() => onOpenChat('plan-thread')}>Open plan chat</button>,
}));
vi.mock('../../../../features/memory/public.js', () => ({ MemoryPage: () => null }));
vi.mock('../../../../features/library/public.js', () => ({ LibraryPage: () => null }));
vi.mock('../../model/pages.js', () => ({ PlaceholderPage: () => null }));
vi.mock('../ConsoleRouteContent.js', () => ({
  ConsoleRouteContent: ({ loops, plans }: {
    loops: { onOpenThread: (thread: string) => void; onNavigate: (route: string) => void };
    plans: { renderPlans: () => React.JSX.Element };
  }) => <>
    {plans.renderPlans()}
    <button onClick={() => loops.onOpenThread('loop-thread')}>Open Loop thread</button>
    <button onClick={() => loops.onNavigate('loops')}>Open Loop list</button>
  </>,
}));

import { ConsoleFeatureRoutes } from '../ConsoleFeatureRoutes.js';

test('Plan and Loop user thread-open ports record explicit navigation while ordinary routes stay plain', async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div'); const root = createRoot(host);
  const navigate = vi.fn(), navigateExplicitly = vi.fn();
  const ports = {
    conversation: { route: null }, plans: { openPlanInWorkspace: vi.fn() },
    root: { route: 'plans', routeState: { plansRoute: {} }, homeDraft: {},
      currentUser: { id: 'user' }, workspace: { repositories: [], threads: [] } },
    shell: { navigate, navigateExplicitly }, workspace: {}, library: {}, workspaceCommands: {},
    lifecycle: { openTaskConversation: vi.fn() },
  };
  try {
    await act(async () => root.render(<ConsoleFeatureRoutes ports={ports as never} />));
    const buttons = [...host.querySelectorAll('button')];
    await act(async () => { for (const button of buttons) button.click(); });
    expect(navigateExplicitly.mock.calls).toEqual([['thread:plan-thread'], ['thread:loop-thread']]);
    expect(navigate.mock.calls).toEqual([['loops']]);
  } finally { await act(async () => root.unmount()); }
});
