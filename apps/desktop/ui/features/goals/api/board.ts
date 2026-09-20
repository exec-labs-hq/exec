import { invokeFinite } from '../../../platform/tauri/client.js';
import { isBrowserPreview } from '../../../platform/tauri/runtime.js';
import {
  decodeGoalBoardPage,
  type GoalBoardPage,
} from '../model/goal-board.js';

export const GOAL_BOARD_PAGE_LIMIT = 200;

export async function goalBoardList(
  repositoryId: string,
  cursor?: string,
): Promise<GoalBoardPage> {
  if (isBrowserPreview) return { items: [], nextCursor: null };
  const page = await invokeFinite<unknown>('goal_board_list', {
    repository_id: repositoryId,
    cursor: cursor ?? null,
    limit: GOAL_BOARD_PAGE_LIMIT,
  });
  return decodeGoalBoardPage(page);
}
