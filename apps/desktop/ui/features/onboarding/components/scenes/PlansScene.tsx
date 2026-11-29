import { PLAN_BOARD_COLUMNS, PlanBoardLane, type PlanBoardItem, type PlanLane } from '../../../plans/public.js';
import { SceneWindow } from './SceneWindow.js';

/** A believable plan, built from the real plan type so the real card renders it unchanged. */
function plan(id: string, lane: PlanLane, title: string, summary: string, done: number, total: number, harness: string): PlanBoardItem {
  return {
    folder: `onboarding-${id}`, id, kind: 'feature', lane, invalidReason: null, title, summary,
    updatedAt: '2026-01-01T00:00:00Z', threadId: null, authorHarnessId: harness, workspaceThreadId: null,
    checklistDone: done, checklistTotal: total, files: [], latestReview: null,
  };
}

const ITEMS: readonly PlanBoardItem[] = [
  plan('P-14', 'planned', 'Saved carts', 'Keep a cart across devices for signed-in shoppers.', 0, 4, 'codex'),
  plan('P-12', 'building', 'One-page checkout', 'Merge shipping and payment into one step.', 3, 5, 'claude_code'),
  plan('P-13', 'building', 'Order emails', 'Send a receipt and a shipping update.', 1, 3, 'pi'),
];
const SHOWN: readonly PlanLane[] = ['planned', 'building'];
const noop = (): void => undefined;

/** The real Plans board lanes with real plan cards, running off the window's edge as the board does. */
export function PlansScene(): React.JSX.Element {
  return (
    <SceneWindow route="plans">
      <div className="flex min-h-0 flex-1 gap-1 overflow-hidden px-3 pt-3">
        {PLAN_BOARD_COLUMNS.filter((meta) => SHOWN.includes(meta.id)).map((meta) => (
          <PlanBoardLane key={meta.id} meta={meta} items={ITEMS.filter((item) => item.lane === meta.id)} onOpen={noop} />
        ))}
      </div>
    </SceneWindow>
  );
}
