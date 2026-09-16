import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { useMemo } from 'react';
import { PlanBoardSkeleton } from '../../../components/skeletons/index.js';
import { useCadence } from '../provider/CadenceContext.js';
import { usePlanBoardKeyboard } from './hooks/usePlanBoardKeyboard.js';
import { groupPlansForBoard, PLAN_BOARD_COLUMNS } from './model/columns.js';
import { planKeys } from './model/plan-keys.js';
import { PlanBoardLane } from './PlanBoardLane.js';
import type { PlanBoardHarnessIconRenderer } from './PlanBoardCard.js';

export function PlanBoard({
  repositoryId,
  unavailablePlanIds,
  defaultHarnessId,
  renderHarnessIcon,
  onOpenPlan,
}: {
  repositoryId: string;
  unavailablePlanIds: ReadonlySet<string>;
  defaultHarnessId: string;
  renderHarnessIcon: PlanBoardHarnessIconRenderer;
  onOpenPlan: (planId: string) => void;
}): React.JSX.Element {
  const { plans, plansStatus, refreshPlans } = useCadence();
  const { boardRef, onBoardKeyDown } = usePlanBoardKeyboard();
  const visible = useMemo(() => repositoryId === 'all' ? plans : plans.filter((plan) => plan.cloudRepositoryId === repositoryId), [plans, repositoryId]);
  const keys = useMemo(() => planKeys(plans.map((plan) => plan.id)), [plans]);
  const plansByColumn = useMemo(() => groupPlansForBoard(visible), [visible]);
  if (plansStatus === 'loading' && plans.length === 0) return <PlanBoardSkeleton />;
  if (plansStatus === 'error' && plans.length === 0) return <div className="grid min-h-0 flex-1 place-items-center px-6"><Banner status="error" title="Couldn't load plans." container="card" className="w-full max-w-[320px]" endContent={<Button label="Try again" variant="secondary" size="sm" onClick={() => void refreshPlans()} />} /></div>;
  if (plans.length === 0) return <div className="grid h-full place-items-center px-6"><EmptyState title="No plans yet" description="Plans appear here and move across the board as work moves through its lifecycle." /></div>;
  return <div className="cadence-kanban flex min-h-0 flex-1 flex-col bg-background">
    {plansStatus === 'error' && plans.length > 0 && <Banner status="error" title="Couldn't refresh plans." description="Showing the last known plans." container="section" endContent={<Button label="Try again" variant="secondary" size="sm" onClick={() => void refreshPlans()} />} />}
    <div ref={boardRef} role="region" tabIndex={0} aria-label="Plan board" onKeyDown={onBoardKeyDown} className="kanban-scroller flex min-h-0 flex-1 gap-3 overflow-x-auto overflow-y-hidden px-4 pt-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70">
      {PLAN_BOARD_COLUMNS.map((meta) => <PlanBoardLane key={meta.id} meta={meta} plans={plansByColumn[meta.id]} keys={keys} showRepository={repositoryId === 'all'} unavailablePlanIds={unavailablePlanIds} defaultHarnessId={defaultHarnessId} renderHarnessIcon={renderHarnessIcon} onOpen={onOpenPlan} />)}
    </div>
  </div>;
}
