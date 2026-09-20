import { StatusDot } from '@astryxdesign/core/StatusDot';
import type { DisplayGoalBoardItem, GoalBoardColumn, GoalBoardRun, LocalGoalBoardItem } from '../model/goal-board.js';
import { GOAL_BOARD_COLUMN_WIDTH } from '../model/goal-board.js';
import { goalLaneTone } from './model/goal-card-presentation.js';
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
      <header className="flex h-9 shrink-0 items-center gap-1.5 px-2">
        <StatusDot variant={goalLaneTone(meta.id)} label={`${meta.title} lane`} />
        <h2 className="text-[12.5px] font-medium text-foreground">{meta.title}</h2>
        <span className="text-[11.5px] tabular-nums text-muted-foreground">{items.length}</span>
      </header>
      <div className="kanban-scroller min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {items.length === 0
          ? <p className="pt-1 text-[11.5px] leading-(--type-hint-line-height) text-muted-foreground">{meta.empty}</p>
          : <div className="flex flex-col gap-2">{items.map((item) => (
            <GoalBoardCard
              key={item.goal.id}
              item={item}
              laneTitle={meta.title}
              onOpen={item.isLocal === false ? undefined : () => onOpen(item)}
              onContinueRun={item.isLocal === false ? undefined : onContinueRun}
              onReview={item.isLocal === false ? undefined : () => onOpen(item, 'changes')}
              onOpenPlan={item.isLocal === false ? onOpenPlan : undefined}
            />
          ))}</div>}
      </div>
    </section>
  );
}
