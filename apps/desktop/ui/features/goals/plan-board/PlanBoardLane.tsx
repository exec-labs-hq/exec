import { PLAN_BOARD_COLUMN_WIDTH, type PlanBoardColumn, type PlanBoardItem } from '../model/plan-board.js';
import { PlanBoardCard, type PlanOpenTarget } from './PlanBoardCard.js';

export function PlanBoardLane({
  meta,
  items,
  onOpen,
}: {
  meta: PlanBoardColumn;
  items: readonly PlanBoardItem[];
  onOpen: (target: PlanOpenTarget) => void;
}): React.JSX.Element {
  return (
    <section
      data-plan-lane={meta.id}
      aria-label={`${meta.title}, ${items.length} ${items.length === 1 ? 'plan' : 'plans'}`}
      className="flex h-full shrink-0 flex-col"
      style={{ flexBasis: PLAN_BOARD_COLUMN_WIDTH, width: PLAN_BOARD_COLUMN_WIDTH }}
    >
      <header className="flex h-9 shrink-0 items-center gap-2 px-1">
        <h2 className="text-[12.5px] font-medium text-foreground">{meta.title}</h2>
        <span className="text-[11.5px] tabular-nums text-muted-foreground">{items.length}</span>
      </header>
      <div className="kanban-scroller flex min-h-0 flex-1 flex-col overflow-y-auto px-1 pb-3">
        {items.length === 0
          ? <p className="m-0 flex-1 rounded-card border border-dashed border-border px-3 pt-5 text-center text-[12px] text-muted-foreground transition-colors duration-(--duration-fast) hover:border-primary/40 hover:bg-card/40">{meta.empty}</p>
          : (
            <div className="flex flex-col gap-2">
              {items.map((item) => <PlanBoardCard key={item.folder} item={item} laneTitle={meta.title} onOpen={onOpen} />)}
            </div>
          )}
      </div>
    </section>
  );
}
