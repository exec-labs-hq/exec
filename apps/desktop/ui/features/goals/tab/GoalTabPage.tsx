import type { ReactNode } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { useEffect, useState } from 'react';
import type { GoalBoardGoal } from '../model/goal-board.js';
import type { GoalTabRun, GoalTabView } from '../model/goal-tab.js';
import { useGoalTab } from '../runtime/useGoalTab.js';
import { GoalTabChanges } from './GoalTabChanges.js';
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
    <main className="flex h-full min-h-0 flex-col" aria-label={`Goal ${detail.goal.key}`}>
      <header className="shrink-0 border-b border-border px-4 pt-3">
        <p className="font-mono type-micro text-muted-foreground">{detail.goal.key}</p>
        <h1 className="mt-1 truncate text-[16px] font-medium text-foreground">{detail.goal.title}</h1>
        <nav className="mt-3 flex items-center gap-4" role="tablist" aria-label="Goal views">
          <GoalTabButton label="Runs" selected={view === 'runs'} onSelect={() => selectView('runs')} />
          <GoalTabButton label="Plan" selected={view === 'plan'} onSelect={() => selectView('plan')} />
          <GoalTabButton label="Changes" selected={view === 'changes'} onSelect={() => selectView('changes')} />
        </nav>
      </header>
      {error && status === 'ready' && (
        <Banner
          status="error"
          title="Couldn't refresh this Goal."
          description="Showing the last known information."
          container="section"
          endContent={<Button label="Try again" variant="secondary" size="sm" onClick={() => void refresh()} />}
        />
      )}
      {view === 'plan'
        ? <div className="min-h-0 flex-1"><GoalTabPlan planId={detail.goal.planId} renderPlan={renderPlan} /></div>
        : <div className="min-h-0 flex-1 overflow-auto px-4 py-4">
          {view === 'runs' && (
            <GoalTabRuns
              runs={detail.runs.items}
              selectedRun={selectedRun}
              hasMore={detail.runs.nextCursor !== null}
              loadingMore={loadingMoreRuns}
              onSelectRun={setSelectedRunId}
              onLoadMore={() => void loadMoreRuns()}
            />
          )}
          {view === 'changes' && <GoalTabChanges goal={detail.goal} run={selectedRun} renderChanges={renderChanges} />}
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
      className={`-mb-px border-b py-2 text-[12px] outline-none transition-colors duration-(--duration-fast) focus-visible:text-foreground ${selected ? 'border-foreground text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}`}
    >
      {label}
    </button>
  );
}
