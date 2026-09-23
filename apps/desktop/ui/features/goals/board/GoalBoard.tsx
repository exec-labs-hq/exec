import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { useCallback, useMemo, useState } from 'react';
import { useOrganizationMembers } from '../runtime/useOrganizationMembers.js';
import {
  GOAL_BOARD_COLUMNS,
  GOAL_BOARD_COLUMN_WIDTH,
  groupGoalsForBoard,
  type DisplayGoalBoardItem,
  type GoalBoardRun,
  type LocalGoalBoardItem,
} from '../model/goal-board.js';
import { useGoalBoard, type GoalBoardScope } from '../runtime/useGoalBoard.js';
import { useGoalBoardKeyboard } from './hooks/useGoalBoardKeyboard.js';
import { GoalBoardInspector } from './GoalBoardInspector.js';
import { GoalBoardLane } from './GoalBoardLane.js';

export type GoalBoardInitialView = 'runs' | 'changes';

export function GoalBoard({
  repositoryId,
  scope = 'mine',
  organizationId = null,
  currentUserId = null,
  onOpenGoal,
  onContinueRun,
  onError,
  onOpenPlan,
}: {
  repositoryId: string | null;
  scope?: GoalBoardScope;
  organizationId?: string | null;
  currentUserId?: string | null;
  onOpenGoal: (item: LocalGoalBoardItem, initialView?: GoalBoardInitialView) => void;
  onContinueRun?: (run: { id: string; threadId: string }) => Promise<void>;
  onError?: (error: unknown) => void;
  onOpenPlan?: (planId: string) => void;
}): React.JSX.Element {
  const {
    items,
    status,
    hasMore,
    loadingMore,
    laneAnnouncement,
    refresh,
    loadMore,
  } = useGoalBoard(repositoryId, { scope, organizationId, currentUserId });
  const membersByUserId = useOrganizationMembers(scope === 'team' ? organizationId : null);
  const { boardRef, onBoardKeyDown } = useGoalBoardKeyboard();
  const [inspectedGoal, setInspectedGoal] = useState<DisplayGoalBoardItem | null>(null);
  const displayItems = useMemo(() => items.map((item) => {
    if (item.isLocal !== false) return item;
    const name = membersByUserId[item.goal.userId]?.display_name.trim();
    return name ? { ...item, ownerDisplayName: name } : item;
  }), [items, membersByUserId]);
  const goalsByLane = useMemo(() => groupGoalsForBoard(displayItems), [displayItems]);
  const handleOpenGoal = useCallback((item: LocalGoalBoardItem) => {
    setInspectedGoal(item);
  }, []);
  const continueRun = useCallback(async (run: GoalBoardRun): Promise<void> => {
    if (!onContinueRun) return;
    try {
      await onContinueRun({ id: run.id, threadId: run.threadId });
      await refresh();
    } catch (error) {
      onError?.(error);
    }
  }, [onContinueRun, onError, refresh]);

  if (scope === 'mine' && !repositoryId) {
    return <div className="grid h-full place-items-center px-6"><EmptyState title="Open a repository" description="Goals appear here after you open a repository." /></div>;
  }
  if (scope === 'team' && !organizationId) {
    return <div className="grid h-full place-items-center px-6"><EmptyState title="No team workspace" description="Join a workspace to view team goals." /></div>;
  }
  if (status === 'loading' && items.length === 0) return <GoalBoardSkeleton />;
  if (status === 'error' && items.length === 0) {
    return <div className="grid min-h-0 flex-1 place-items-center px-6"><Banner status="error" title="Couldn't load goals." container="card" className="w-full max-w-[320px]" endContent={<Button label="Try again" variant="secondary" size="sm" onClick={() => void refresh()} />} /></div>;
  }
  if (items.length === 0) {
    return <div className="grid h-full place-items-center px-6"><EmptyState title={scope === 'team' ? 'No team goals yet' : 'No goals yet'} description={scope === 'team' ? 'Team goals appear here as they are shared.' : 'Describe a task in the prompt and Exec will track it here.'} /></div>;
  }
  return (
    <div className="cadence-kanban flex min-h-0 flex-1 flex-col bg-background">
      <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">{laneAnnouncement}</p>
      {status === 'error' && <Banner status="error" title="Couldn't refresh goals." description="Showing the last known goals." container="section" endContent={<Button label="Try again" variant="secondary" size="sm" onClick={() => void refresh()} />} />}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div ref={boardRef} role="region" tabIndex={0} aria-label={`${scope === 'team' ? 'Team' : 'My'} Goal board`} onKeyDown={onBoardKeyDown} className="kanban-scroller flex min-h-0 flex-1 gap-3 overflow-x-auto overflow-y-hidden px-4 pt-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70">
          {GOAL_BOARD_COLUMNS.map((meta) => <GoalBoardLane key={meta.id} meta={meta} items={goalsByLane[meta.id]} onOpen={handleOpenGoal} onContinueRun={onContinueRun ? (run) => void continueRun(run) : undefined} onOpenPlan={onOpenPlan} />)}
        </div>
        {inspectedGoal && (
          <GoalBoardInspector
            item={inspectedGoal}
            onClose={() => setInspectedGoal(null)}
            onOpenInWorkspace={() => {
              if (inspectedGoal.isLocal !== false) {
                onOpenGoal(inspectedGoal);
              }
            }}
            onContinueRun={onContinueRun ? (run) => void continueRun(run) : undefined}
          />
        )}
      </div>
      {hasMore && (
        <div className="flex shrink-0 justify-center border-t border-border px-4 py-2">
          <Button
            label={loadingMore ? 'Loading more goals' : 'Load more goals'}
            variant="secondary"
            size="sm"
            isLoading={loadingMore}
            isDisabled={loadingMore}
            onClick={() => void loadMore()}
          />
        </div>
      )}
    </div>
  );
}

function GoalBoardSkeleton(): React.JSX.Element {
  return <div className="flex h-full min-h-0 flex-1 overflow-x-auto p-6" role="status"><p className="sr-only">Loading goals</p><div aria-hidden="true" className="flex h-full min-w-full gap-3">{GOAL_BOARD_COLUMNS.map((lane) => <div key={lane.id} className="shrink-0" style={{ width: GOAL_BOARD_COLUMN_WIDTH }}><div className="h-9 bg-muted" /><div className="mt-2 h-28 rounded-card border border-border bg-card" /></div>)}</div></div>;
}
