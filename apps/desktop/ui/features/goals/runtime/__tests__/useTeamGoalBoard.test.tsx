import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { TeamGoalBoardItem } from '../../model/goal-board.js';

const mocks = vi.hoisted(() => ({
  goalBoardList: vi.fn(),
  teamGoalBoardList: vi.fn(),
  on: vi.fn(),
}));

vi.mock('../../api/board.js', () => ({ goalBoardList: mocks.goalBoardList }));
vi.mock('../../api/team-board.js', () => ({ teamGoalBoardList: mocks.teamGoalBoardList }));
vi.mock('../../../../platform/tauri/events.js', () => ({ on: mocks.on }));

import { useGoalBoard } from '../useGoalBoard.js';

let host: HTMLDivElement;
let root: Root;
let board: ReturnType<typeof useGoalBoard>;

function teamItem(id: string, ownerUserId: string): TeamGoalBoardItem {
  return {
    isLocal: false,
    goal: {
      id, userId: ownerUserId, organizationId: 'org_1', repositoryId: 'repo_1', slug: id,
      key: `EXE-${id}`, title: id, objective: 'Team objective.', origin: 'schedule', planId: null,
      priority: 'none', version: 1, createdAtMs: 1, updatedAtMs: 2, archivedAtMs: null,
    },
    latestRun: null, lane: 'scheduled', repository: null, schedule: null, ownerDisplayName: ownerUserId, plan: null,
  };
}

function BoardProbe(): React.JSX.Element {
  board = useGoalBoard(null, { scope: 'team', organizationId: 'org_1', currentUserId: 'user_me' });
  return <output>{board.items.length}</output>;
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

test('Team scope reads the cloud source and excludes the current owner without a local event subscription', async () => {
  mocks.teamGoalBoardList.mockResolvedValueOnce({
    items: [teamItem('goal_mine', 'user_me'), teamItem('goal_theirs', 'user_other')], nextCursor: null,
  });

  await act(async () => {
    root.render(<BoardProbe />);
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(mocks.teamGoalBoardList).toHaveBeenCalledWith('org_1', undefined);
  expect(mocks.goalBoardList).not.toHaveBeenCalled();
  expect(mocks.on).not.toHaveBeenCalled();
  expect(board.items.map((item) => item.goal.id)).toEqual(['goal_theirs']);
});
