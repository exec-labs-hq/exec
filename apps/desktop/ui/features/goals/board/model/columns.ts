import type { RemotePlan } from '../../model/contracts.js';
import { planLaneStatus, type PlanDisplayStatus } from '../../model/status.js';

export type BoardPlanStatus = PlanDisplayStatus;

export interface PlanBoardColumn {
  id: BoardPlanStatus;
  title: string;
  empty: string;
}

/** Triage order keeps work needing attention visible before completed work. */
export const PLAN_BOARD_COLUMNS: readonly PlanBoardColumn[] = [
  { id: 'draft', title: 'Draft', empty: 'No drafts yet.' },
  { id: 'blocked', title: 'Blocked', empty: 'Nothing blocked.' },
  { id: 'in_progress', title: 'In progress', empty: 'Nothing in progress.' },
  { id: 'review', title: 'Review', empty: 'Nothing in review.' },
  { id: 'done', title: 'Done', empty: 'Nothing finished yet.' },
];

export const PLAN_BOARD_COLUMN_WIDTH = 300;

export function groupPlansForBoard(plans: readonly RemotePlan[]): Record<BoardPlanStatus, RemotePlan[]> {
  const grouped: Record<BoardPlanStatus, RemotePlan[]> = {
    draft: [],
    blocked: [],
    in_progress: [],
    review: [],
    done: [],
  };
  for (const plan of plans) grouped[planLaneStatus(plan)].push(plan);
  for (const rows of Object.values(grouped)) rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return grouped;
}
