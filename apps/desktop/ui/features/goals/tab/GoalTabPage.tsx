import type { ReactNode } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { useEffect, useState } from 'react';
import type { GoalBoardGoal } from '../model/goal-board.js';
import type { GoalTabRun, GoalTabView } from '../model/goal-tab.js';
import { useGoalTab } from '../runtime/useGoalTab.js';
import { GoalTabPlan } from './GoalTabPlan.js';
import { GoalTabRuns } from './GoalTabRuns.js';

export function GoalTabPage({
  goalId,
  initialView = 'runs',
  onViewChange,
  renderPlan,
  renderChanges,
}: {
  goalId: string;
  initialView?: GoalTabView;
  onViewChange?: (view: GoalTabView) => void;
  renderPlan?: (planId: string) => ReactNode;
  renderChanges?: (context: { goal: GoalBoardGoal; run: GoalTabRun | null }) => ReactNode;
}): React.JSX.Element {
  const { detail, status, error, loadingMoreRuns, refresh, loadMoreRuns } = useGoalTab(goalId);
  const [view, setView] = useState<GoalTabView>(initialView);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const selectedRun = detail?.runs.items.find((run) => run.id === selectedRunId) ?? detail?.runs.items[0] ?? null;

  useEffect(() => {
    setView(initialView);
    setSelectedRunId(null);
  }, [goalId, initialView]);

  const selectView = (next: GoalTabView): void => {
    setView(next);
    onViewChange?.(next);
  };

  if (status === 'loading' && !detail) {
    return <div className="px-4 py-5 text-[12.5px] text-muted-foreground">Loading Goal.</div>;
  }
  if (!detail) {
    return (
      <div className="grid h-full place-items-center px-6">
        <Banner
          status="error"
          title={error ?? 'Could not load this Goal.'}
          container="card"
          endContent={<Button label="Try again" variant="secondary" size="sm" onClick={() => void refresh()} />}
        />
      </div>
    );
  }

  return (
    <main className="flex h-full min-h-0 flex-col bg-background" aria-label={`Goal ${detail.goal.key}`}>
      <header className="shrink-0 border-b border-border/80 bg-card/30 px-6 pt-4">
        <div className="mx-auto max-w-[840px]">
          <div className="flex items-center gap-2">
            <span className="font-mono type-micro font-medium text-muted-foreground">{detail.goal.key}</span>
            <span className="rounded-sm border border-border/60 bg-muted/40 px-1.5 py-0.5 type-micro font-medium text-muted-foreground capitalize">{detail.goal.origin}</span>
          </div>
          <h1 className="mt-1.5 text-[18px] font-semibold tracking-tight text-foreground">{detail.goal.title}</h1>
          {detail.goal.objective && (
            <p className="mt-1 max-w-[700px] text-[12.5px] leading-relaxed text-muted-foreground line-clamp-2">{detail.goal.objective}</p>
          )}
          <nav className="mt-3.5 flex items-center gap-6" role="tablist" aria-label="Goal views">
            <GoalTabButton label="Activity" selected={view === 'runs'} onSelect={() => selectView('runs')} />
            <GoalTabButton label="Plan" selected={view === 'plan'} onSelect={() => selectView('plan')} />
          </nav>
        </div>
      </header>
      {error && status === 'ready' && (
        <div className="mx-auto w-full max-w-[840px] px-6 pt-4">
          <Banner
            status="error"
            title="Couldn't refresh this Goal."
            description="Showing the last known information."
            container="section"
            endContent={<Button label="Try again" variant="secondary" size="sm" onClick={() => void refresh()} />}
          />
        </div>
      )}
      {view === 'plan'
        ? <div className="min-h-0 flex-1"><GoalTabPlan planId={detail.goal.planId} renderPlan={renderPlan} /></div>
        : <div className="min-h-0 flex-1 overflow-auto px-6 py-6">
          <GoalTabRuns
            runs={detail.runs.items}
            selectedRun={selectedRun}
            hasMore={detail.runs.nextCursor !== null}
            loadingMore={loadingMoreRuns}
            onSelectRun={setSelectedRunId}
            onLoadMore={() => void loadMoreRuns()}
          />
        </div>}
    </main>
  );
}

function GoalTabButton({
  label,
  selected,
  onSelect,
}: {
  label: string;
  selected: boolean;
  onSelect: () => void;
}): React.JSX.Element {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      onClick={onSelect}
      className={`-mb-px border-b-2 py-2 text-[12.5px] font-medium outline-none transition-colors duration-(--duration-fast) focus-visible:text-foreground ${selected ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}`}
    >
      {label}
    </button>
  );
}
