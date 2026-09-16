import type { RemotePlan } from '../model/contracts.js';
import type { PlanBoardColumn } from './model/columns.js';
import { PLAN_BOARD_COLUMN_WIDTH } from './model/columns.js';
import { PlanStatusGlyph } from './PlanBoardGlyphs.js';
import { PlanBoardCard, type PlanBoardHarnessIconRenderer } from './PlanBoardCard.js';

export function PlanBoardLane({
  meta,
  plans,
  keys,
  showRepository,
  unavailablePlanIds,
  defaultHarnessId,
  renderHarnessIcon,
  onOpen,
}: {
  meta: PlanBoardColumn;
  plans: readonly RemotePlan[];
  keys: ReadonlyMap<string, string>;
  showRepository: boolean;
  unavailablePlanIds: ReadonlySet<string>;
  defaultHarnessId: string;
  renderHarnessIcon: PlanBoardHarnessIconRenderer;
  onOpen: (planId: string) => void;
}): React.JSX.Element {
  return <section role="group" aria-label={`${meta.title}, ${plans.length} ${plans.length === 1 ? 'plan' : 'plans'}`}
    className="flex h-full shrink-0 flex-col rounded-t-card" style={{ flexBasis: PLAN_BOARD_COLUMN_WIDTH, width: PLAN_BOARD_COLUMN_WIDTH }}>
    <header className="flex h-9 shrink-0 items-center gap-1.5 px-2"><PlanStatusGlyph status={meta.id} /><h2 className="text-[12.5px] font-medium tracking-[-0.01em] text-foreground">{meta.title}</h2><span className="text-[11.5px] tabular-nums text-muted-foreground">{plans.length}</span></header>
    <div className="kanban-scroller min-h-0 flex-1 overflow-y-auto px-2 pb-3">
      {plans.length === 0 ? <p className="pt-1 text-[11.5px] leading-(--type-hint-line-height) text-muted-foreground">{meta.empty}</p> : <div className="flex flex-col gap-2">{plans.map((plan) => <PlanBoardCard key={plan.id} plan={plan} planKey={keys.get(plan.id) ?? ''} laneTitle={meta.title} showRepository={showRepository} unavailable={unavailablePlanIds.has(plan.id)} defaultHarnessId={defaultHarnessId} renderHarnessIcon={renderHarnessIcon} onOpen={() => onOpen(plan.id)} />)}</div>}
    </div>
  </section>;
}
