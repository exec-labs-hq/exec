import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { SquareKanban } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import { groupPlansByLane, PLAN_BOARD_COLUMN_WIDTH, PLAN_BOARD_COLUMNS } from '../model/plan-board.js';
import { usePlanBoard } from '../runtime/usePlanBoard.js';
import { usePlanBoardKeyboard } from './hooks/usePlanBoardKeyboard.js';
import type { PlanOpenTarget } from './PlanBoardCard.js';
import { PlanBoardLane } from './PlanBoardLane.js';
import { PlanModal } from './PlanModal.js';
import type { PlanFileTarget } from '../workspace/useOpenPlanInWorkspace.js';

/** The Plans board: one card per plan folder, five lanes from the plan header. */
export function PlanBoard({
  repositoryId,
  onOpenChat,
  onOpenPlanFile,
}: {
  repositoryId: string | null;
  onOpenChat: (threadId: string) => void;
  onOpenPlanFile: (target: PlanFileTarget) => Promise<void>;
}): React.JSX.Element {
  const { items, truncated, status, announcement, refresh } = usePlanBoard(repositoryId);
  const { boardRef, onBoardKeyDown } = usePlanBoardKeyboard();
  const byLane = useMemo(() => groupPlansByLane(items), [items]);
  const [openTarget, setOpenTarget] = useState<PlanOpenTarget | null>(null);
  // The modal follows the live card, so a plan that moves lane stays readable.
  const opened = openTarget === null ? null : items.find((item) => item.folder === openTarget.folder) ?? null;
  // A plan that disappears closes the modal for good, rather than reopening
  // it if a folder of that name comes back later.
  const openFolderGone = openTarget !== null && status === 'ready' && opened === null;
  useEffect(() => {
    if (openFolderGone) setOpenTarget(null);
  }, [openFolderGone]);
  const retry = <Button label="Try again" variant="secondary" size="sm" onClick={() => void refresh()} />;

  if (!repositoryId) {
    return (
      <div className="grid h-full place-items-center px-6">
        <EmptyState title="Open a repository" description="Plans appear here after you open a repository." />
      </div>
    );
  }
  if ((status === 'loading' || status === 'idle') && items.length === 0) return <PlanBoardSkeleton />;
  if (status === 'error' && items.length === 0) {
    return (
      <div className="grid min-h-0 flex-1 place-items-center px-6">
        <Banner status="error" title="Couldn't load plans." container="card" className="w-full max-w-[320px]" endContent={retry} />
      </div>
    );
  }
  if (items.length === 0) {
    return (
      <div className="grid h-full place-items-center px-6">
        <EmptyState
          className="rounded-card border-2 border-dotted border-muted-foreground/50 px-10 py-6 min-w-[480px] !gap-2.5 whitespace-nowrap [&_*]:whitespace-nowrap [&>div]:max-w-none [&_h3]:leading-tight"
          icon={(
            <div className="flex size-10 items-center justify-center text-muted-foreground">
              <SquareKanban className="size-6" />
            </div>
          )}
          title="No plans yet"
          description="Plans appear here when an agent creates one in Plan mode."
        />
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
      <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">{announcement}</p>
      {status === 'error' && (
        <Banner status="error" title="Couldn't refresh plans." description="Showing the last known plans." container="section" endContent={retry} />
      )}
      {truncated && (
        <Banner status="warning" title="Showing the newest plans." description="This project has more plans than the board can list." container="section" />
      )}
      <div
        ref={boardRef}
        role="region"
        tabIndex={0}
        aria-label="Plan board"
        onKeyDown={onBoardKeyDown}
        className="kanban-scroller flex min-h-0 flex-1 gap-4 overflow-x-auto overflow-y-hidden px-5 pt-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
      >
        {PLAN_BOARD_COLUMNS.map((meta) => (
          <PlanBoardLane key={meta.id} meta={meta} items={byLane[meta.id]} onOpen={setOpenTarget} />
        ))}
      </div>
      {opened && openTarget && (
        <PlanModal
          repositoryId={repositoryId}
          item={opened}
          tab={openTarget.tab}
          onTabChange={(tab) => setOpenTarget({ folder: opened.folder, tab })}
          onClose={() => setOpenTarget(null)}
          onOpenChat={(threadId) => {
            setOpenTarget(null);
            onOpenChat(threadId);
          }}
          onOpenPlanFile={async (target) => {
            await onOpenPlanFile(target);
            setOpenTarget(null);
          }}
        />
      )}
    </div>
  );
}

/** Five lanes with one placeholder card each, at the real lane width. */
function PlanBoardSkeleton(): React.JSX.Element {
  return (
    <div className="flex min-h-0 flex-1 gap-4 overflow-hidden px-5 pt-3" role="status">
      <p className="sr-only">Loading plans</p>
      {PLAN_BOARD_COLUMNS.map((lane) => (
        <div key={lane.id} aria-hidden="true" className="flex shrink-0 flex-col gap-2 px-1" style={{ width: PLAN_BOARD_COLUMN_WIDTH }}>
          <div className="flex h-9 items-center"><div className="h-3 w-16 rounded-compact-control bg-muted" /></div>
          <div className="h-[92px] animate-pulse rounded-card border border-border/70 bg-card" />
        </div>
      ))}
    </div>
  );
}
