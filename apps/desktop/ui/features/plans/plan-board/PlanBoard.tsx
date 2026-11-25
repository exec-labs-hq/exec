import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { EmptyStateCard } from '../../../components/EmptyStateCard.js';
import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { SquareKanban } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { groupPlansByLane, PLAN_BOARD_COLUMN_WIDTH, PLAN_BOARD_COLUMNS } from '../model/plan-board.js';
import { OVERVIEW_TAB } from '../model/plan-presentation.js';
import { usePlanBoard } from '../runtime/usePlanBoard.js';
import { usePlanBoardKeyboard } from './hooks/usePlanBoardKeyboard.js';
import type { PlanOpenTarget } from './PlanBoardCard.js';
import { PlanBoardLane } from './PlanBoardLane.js';
import { PlanDrawer } from './PlanDrawer.js';
import type { PlanFileTarget } from '../workspace/useOpenPlanInWorkspace.js';

/** One card per plan folder, grouped by the status in its Markdown header. */
export function PlanBoard({
  repositoryId,
  initialFolder,
  onOpenChat,
  onOpenPlanFile,
}: {
  repositoryId: string | null;
  initialFolder?: string;
  onOpenChat: (threadId: string) => void;
  onOpenPlanFile: (target: PlanFileTarget, isCurrent?: () => boolean) => Promise<void>;
}): React.JSX.Element {
  const { items, truncated, status, announcement, refresh } = usePlanBoard(repositoryId);
  const { boardRef, onBoardKeyDown } = usePlanBoardKeyboard();
  const byLane = useMemo(() => groupPlansByLane(items), [items]);
  const [openTarget, setOpenTarget] = useState<PlanOpenTarget | null>(
    () => initialFolder ? { folder: initialFolder, tab: OVERVIEW_TAB } : null,
  );
  const drawerEpochRef = useRef(0);
  const returnFocusRef = useRef<{ folder: string; element: HTMLElement | null; restore: boolean } | null>(
    initialFolder ? { folder: initialFolder, element: null, restore: true } : null,
  );
  const openPlan = useCallback((target: PlanOpenTarget) => {
    drawerEpochRef.current += 1;
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const card = boardRef.current?.querySelector(`[data-plan-card="${target.folder.replace(/["\\]/g, '\\$&')}"]`);
    returnFocusRef.current = {
      folder: target.folder,
      element: active && card?.contains(active) ? active : null,
      restore: true,
    };
    setOpenTarget(target);
  }, [boardRef]);
  useEffect(() => () => {
    drawerEpochRef.current += 1;
  }, []);
  // The drawer follows the live card, so a plan that moves lane stays readable.
  const opened = openTarget === null ? null : items.find((item) => item.folder === openTarget.folder) ?? null;
  // A plan that disappears closes the drawer for good, rather than reopening
  // it if a folder of that name comes back later.
  const openFolderGone = openTarget !== null && status === 'ready' && opened === null;
  useEffect(() => {
    if (!openFolderGone) return;
    drawerEpochRef.current += 1;
    setOpenTarget(null);
  }, [openFolderGone]);
  useEffect(() => {
    if (openTarget !== null) return;
    const saved = returnFocusRef.current;
    if (saved === null) return;
    returnFocusRef.current = null;
    if (!saved.restore) return;
    if (saved.element?.isConnected) {
      saved.element.focus();
      return;
    }
    const selector = `[data-plan-card="${saved.folder.replace(/["\\]/g, '\\$&')}"] [data-plan-open]`;
    (boardRef.current?.querySelector<HTMLElement>(selector) ?? boardRef.current)?.focus();
  }, [openTarget, boardRef]);
  const retry = <Button label="Try again" variant="secondary" size="sm" onClick={() => void refresh()} />;

  if (!repositoryId) {
    return (
      <div className="grid h-full place-items-center px-6">
        <EmptyStateCard
          variant="hero"
          icon={<SquareKanban className="size-6" />}
          title="Open a repository"
          description="Plans appear here after you open a repository."
          className="min-w-[480px] max-w-[480px] px-10 py-6"
        />
      </div>
    );
  }
  if ((status === 'loading' || status === 'idle') && items.length === 0) return <PlanBoardSkeleton />;
  if (status === 'error' && items.length === 0) {
    return (
      <div className="grid min-h-0 flex-1 place-items-center px-6">
        <ErrorNotice title="Couldn't load plans." action={{ label: 'Try again', onClick: () => refresh() }} />
        {retry}
      </div>
    );
  }
  if (items.length === 0) {
    return (
      <div className="grid h-full place-items-center px-6">
        <EmptyStateCard
          variant="hero"
          icon={<SquareKanban className="size-6" />}
          title="No plans yet"
          description="Plans appear here when an agent creates one in Plan mode."
          className="min-w-[480px] max-w-[480px] px-10 py-6"
        />
      </div>
    );
  }
  const drawerOpen = Boolean(opened && openTarget);
  return (
    <div className="relative flex min-h-0 flex-1 flex-col bg-background">
      <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">{announcement}</p>
      <div inert={drawerOpen} aria-hidden={drawerOpen ? 'true' : undefined} className="flex min-h-0 flex-1 flex-col">
        {status === 'error' && (
          <ErrorNotice
            title="Couldn't refresh plans."
            description="Showing the last known plans."
            action={{ label: 'Try again', onClick: () => refresh() }}
          />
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
            <PlanBoardLane key={meta.id} meta={meta} items={byLane[meta.id]} onOpen={openPlan} />
          ))}
        </div>
      </div>
      {opened && openTarget && (
        <PlanDrawer
          key={opened.folder}
          repositoryId={repositoryId}
          item={opened}
          tab={openTarget.tab}
          onTabChange={(tab) => setOpenTarget({ folder: opened.folder, tab })}
          onClose={() => {
            drawerEpochRef.current += 1;
            setOpenTarget(null);
          }}
          onOpenChat={(threadId) => {
            drawerEpochRef.current += 1;
            if (returnFocusRef.current !== null) returnFocusRef.current.restore = false;
            setOpenTarget(null);
            onOpenChat(threadId);
          }}
          onOpenPlanFile={async (target) => {
            const epoch = drawerEpochRef.current;
            const isCurrent = () => drawerEpochRef.current === epoch;
            await onOpenPlanFile(target, isCurrent);
            if (!isCurrent()) return;
            drawerEpochRef.current += 1;
            if (returnFocusRef.current !== null) returnFocusRef.current.restore = false;
            setOpenTarget(null);
          }}
        />
      )}
    </div>
  );
}

/** One placeholder card per lane, at the real lane width. */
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
