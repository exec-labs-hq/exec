import { Icon } from '@astryxdesign/core/Icon';
import { useId, useState } from 'react';

import { useNow } from '../../../components/hooks/use-now.js';
import { IconAction } from '../../../components/IconAction.js';

import { ChevronDownGlyph, ChevronRightGlyph, OpenRefGlyph } from '../../../components/icons/index.js';
import { EarlierReviews } from '../components/ReviewHistory.js';
import { ReviewReportBody } from '../components/ReviewReportBody.js';
import { openFindingsLabel } from '../model/review-report.js';
import { useWorkspaceReviews } from '../runtime/useReviewReports.js';

const MISSING_FILE = 'That file is no longer in this workspace.';

/**
 * The newest review written in this workspace, under its changes. Nothing
 * shows until a review exists: the Review button below is how one starts.
 */
export function WorkspaceReviewSection({
  repositoryId,
  threadId,
  onOpenPath,
}: {
  repositoryId: string | null;
  threadId: string | null;
  /** Open a repository-relative file in the center pane; false when it is gone. */
  onOpenPath: (relativePath: string) => Promise<boolean>;
}): React.JSX.Element | null {
  const reviews = useWorkspaceReviews(repositoryId, threadId);
  const [collapsed, setCollapsed] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const bodyId = useId();
  const nowMs = useNow(60_000);
  const latest = reviews.data?.reports[0];
  if (latest === undefined) return null;

  const open = async (relativePath: string): Promise<void> => {
    setOpenError(null);
    const opened = await onOpenPath(relativePath).catch(() => false);
    if (!opened) setOpenError(MISSING_FILE);
  };
  const reportPath = `.exec/reviews/${latest.file}`;
  const status = latest.invalidReason === null ? openFindingsLabel(latest.openCount) : 'Needs a fix';

  return (
    <section data-workspace-review aria-label="Latest review" className="shrink-0 border-t border-border">
      <div className="flex items-center gap-1 px-2 pt-1.5">
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-controls={bodyId}
          onClick={() => setCollapsed((value) => !value)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[13px] font-medium text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
        >
          <span className="flex w-3 shrink-0 justify-center">
            <Icon icon={collapsed ? ChevronRightGlyph : ChevronDownGlyph} size="xsm" color="inherit" />
          </span>
          <span className="shrink-0">Review</span>
          <span
            data-review-status
            className={`min-w-0 truncate text-[11.5px] font-normal ${latest.openCount > 0 ? 'text-warning' : ''}`}
          >
            {status}
          </span>
        </button>
        <IconAction label="Open review file" icon={OpenRefGlyph} onClick={() => void open(reportPath)} />
      </div>
      {openError !== null && (
        <p role="status" className="m-0 px-4 pb-1 text-[11.5px] text-muted-foreground">{openError}</p>
      )}
      {!collapsed && (
        // One scroll area, capped at 40% of the window so the changed files above never collapse.
        <div id={bodyId} data-review-scroll className="kanban-scroller max-h-[min(18rem,40vh)] overflow-y-auto px-3 pb-2 pt-0.5">
          <ReviewReportBody report={latest} nowMs={nowMs} onOpenPath={(path) => void open(path)} />
          <EarlierReviews
            reports={reviews.data!.reports.slice(1)}
            total={reviews.data!.reports.length}
            nowMs={nowMs}
            onOpenReport={(report) => void open(`.exec/reviews/${report.file}`)}
          />
        </div>
      )}
    </section>
  );
}
