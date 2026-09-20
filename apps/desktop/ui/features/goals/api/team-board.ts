import { invokeFinite } from '../../../platform/tauri/client.js';
import { isBrowserPreview } from '../../../platform/tauri/runtime.js';
import type { GoalBoardPage } from '../model/goal-board.js';
import { decodeTeamGoalBoardPage } from '../model/team-goal-board.js';

const TEAM_GOAL_BOARD_PAGE_LIMIT = 100;

export async function teamGoalBoardList(
  organizationId: string,
  cursor?: string,
): Promise<GoalBoardPage> {
  if (isBrowserPreview) return { items: [], nextCursor: null };
  const page = await invokeFinite<unknown>('cloud_goal_list', {
    organization_id: organizationId,
    cloud_repository_id: null,
    cursor: cursor ?? null,
    limit: TEAM_GOAL_BOARD_PAGE_LIMIT,
  });
  return decodeTeamGoalBoardPage(page);
}
