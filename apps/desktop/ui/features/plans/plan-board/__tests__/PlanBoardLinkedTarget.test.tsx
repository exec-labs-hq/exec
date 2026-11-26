import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { planItem } from '../../__tests__/plan-fixtures.js';
import type { PlanBoardItem } from '../../model/plan-board.js';
import type { PlanBoardState } from '../../runtime/usePlanBoard.js';
import { PlansPage } from '../../screens/PlansPage.js';

const mocks = vi.hoisted(() => ({ board: { current: null as PlanBoardState | null }, repository: vi.fn() }));
vi.mock('../../runtime/usePlanBoard.js', () => ({
  usePlanBoard: (repositoryId: string) => {
    mocks.repository(repositoryId);
    return mocks.board.current;
  },
}));
vi.mock('../PlanDrawer.js', () => ({
  PlanDrawer: ({ item, tab, onClose }: { item: PlanBoardItem; tab: string; onClose: () => void }) =>
    <div data-drawer={`${item.folder}|${tab}`}><button type="button" onClick={onClose}>Close drawer</button></div>,
}));

test('a chat link selects the correct repository and opens the exact drawer after loading', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const render = () => act(async () => {
    root.render(<PlansPage repositories={[{ id: 'repo_1', name: 'First' }, { id: 'repo_2', name: 'Second' }]}
      activeRepositoryId="repo_1" target={{ repositoryId: 'repo_2', folder: 'EXE-2-launch' }}
      onOpenChat={() => undefined} onOpenPlanFile={async () => undefined} />);
  });
  try {
    mocks.board.current = { items: [], projectName: 'Second', truncated: false, status: 'loading', announcement: null, refresh: async () => undefined };
    await render();
    expect(mocks.repository).toHaveBeenCalledWith('repo_2');
    expect(host.querySelector('[data-drawer]')).toBeNull();

    mocks.board.current = {
      ...mocks.board.current, status: 'ready', items: [
        planItem({ folder: 'EXE-1-other', id: 'EXE-1' }),
        planItem({ folder: 'EXE-2-launch', id: 'EXE-2' }),
      ],
    };
    await render();
    expect(host.querySelector('[data-drawer]')?.getAttribute('data-drawer')).toBe('EXE-2-launch|overview');
    const close = host.querySelector<HTMLButtonElement>('[data-drawer] button')!;
    await act(async () => close.click());
    await render();
    expect(host.querySelector('[data-drawer]')).toBeNull();
    expect(document.activeElement).toBe(host.querySelector('[data-plan-card="EXE-2-launch"] [data-plan-open]'));
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
