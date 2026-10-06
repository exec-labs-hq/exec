import { invokeFinite } from '../../../platform/tauri/client.js';
import { isBrowserPreview } from '../../../platform/tauri/runtime.js';
import { decodePlanBoard, type PlanBoard } from '../model/plan-board.js';

const EMPTY_BOARD: PlanBoard = { projectName: '', items: [], truncated: false };

export async function planBoardList(repositoryId: string): Promise<PlanBoard> {
  if (isBrowserPreview) return EMPTY_BOARD;
  return decodePlanBoard(await invokeFinite<unknown>('plan_board_list', { repository_id: repositoryId }));
}

/** The text of one plan file. `folder` and `file` are names, never paths. */
export async function planFileRead(repositoryId: string, folder: string, file: string): Promise<string> {
  if (isBrowserPreview) return '';
  const result = await invokeFinite<unknown>('plan_file_read', { repository_id: repositoryId, folder, file });
  const text = typeof result === 'object' && result !== null ? (result as Record<string, unknown>).text : undefined;
  if (typeof text !== 'string') throw new Error('Plan response is malformed.');
  return text;
}
