import type { DisplayGoalBoardItem, GoalBoardColumn, GoalBoardRun, LocalGoalBoardItem } from '../model/goal-board.js';
import { GOAL_BOARD_COLUMN_WIDTH } from '../model/goal-board.js';
import { GoalBoardCard } from './GoalBoardCard.js';

export function GoalBoardLane({
  meta,
  items,
  onOpen,
  onContinueRun,
  onOpenPlan,
}: {
  meta: GoalBoardColumn;
  items: readonly DisplayGoalBoardItem[];
  onOpen: (item: LocalGoalBoardItem, initialView?: 'runs' | 'changes') => void;
  onContinueRun?: (run: GoalBoardRun) => void;
  onOpenPlan?: (planId: string) => void;
}): React.JSX.Element {
  return (
    <section
      role="group"
      aria-label={`${meta.title}, ${items.length} ${items.length === 1 ? 'goal' : 'goals'}`}
      className="flex h-full shrink-0 flex-col"
      style={{ flexBasis: GOAL_BOARD_COLUMN_WIDTH, width: GOAL_BOARD_COLUMN_WIDTH }}
    >
      <header className="flex h-9 shrink-0 items-center justify-between px-1">
        <h2 className="type-caption font-medium text-foreground">{meta.title}</h2>
        <span className="rounded-full bg-muted/60 px-2 py-0.5 type-micro font-medium tabular-nums text-muted-foreground">
          {items.length}
        </span>
      </header>
      <div className="kanban-scroller min-h-0 flex-1 overflow-y-auto px-1 pb-3">
        {items.length === 0
          ? <p className="pt-2 text-[12px] leading-relaxed text-muted-foreground">{meta.empty}</p>
          : <div className="flex flex-col gap-2.5">{items.map((item) => (
            <GoalBoardCard
              key={item.goal.id}
              item={item}
              laneTitle={meta.title}
              onOpen={item.isLocal === false ? undefined : () => onOpen(item)}
              onContinueRun={item.isLocal === false ? undefined : onContinueRun}
              onReview={item.isLocal === false ? undefined : () => onOpen(item)}
              onOpenPlan={item.isLocal === false ? onOpenPlan : undefined}
            />
          ))}</div>}
      </div>
    </section>
  );
}
