import { Icon } from '@astryxdesign/core/Icon';
import { useId, useState } from 'react';

import { ChevronDownGlyph, ChevronRightGlyph } from '../../../components/icons/index.js';
import { formatTimeAgo } from '../../../components/time-ago.js';
import {
  MAX_LISTED_REPORTS,
  REPORT_CAP_NOTE,
  earlierReviewsLabel,
  reportSummaryLine,
  type ReviewReport,
} from '../model/review-report.js';

const ROW = 'flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-compact-control px-1.5 py-1 text-left text-[11.5px] leading-4 text-muted-foreground transition-colors duration-(--duration-fast) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70';

/** The note that says the newest 20 are all that is listed. Null below the cap. */
export function ReportCapNote({ total }: { total: number }): React.JSX.Element | null {
  if (total < MAX_LISTED_REPORTS) return null;
  return <p data-review-cap className="m-0 px-1.5 pt-1 text-[11.5px] text-muted-foreground">{REPORT_CAP_NOTE}</p>;
}

/**
 * The reviews older than the newest, one quiet line each, collapsed until
 * asked for. A row opens that report's file. Renders nothing for none.
 */
export function EarlierReviews({
  reports,
  total,
  nowMs,
  onOpenReport,
}: {
  reports: readonly ReviewReport[];
  /** Everything the list returned, newest included, for the cap note. */
  total: number;
  nowMs: number;
  onOpenReport: (report: ReviewReport) => void;
}): React.JSX.Element | null {
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  if (reports.length === 0) return null;
  return (
    <div data-earlier-reviews className="mt-1.5 border-t border-border pt-1">
      <button
        type="button"
        data-earlier-toggle
        aria-expanded={expanded}
        aria-controls={listId}
        onClick={() => setExpanded((value) => !value)}
        className={ROW}
      >
        <Icon icon={expanded ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" />
        <span>{earlierReviewsLabel(reports.length)}</span>
      </button>
      {expanded && (
        <div id={listId}>
          <ul className="m-0 flex list-none flex-col p-0">
            {reports.map((report) => {
              const line = reportSummaryLine(report, formatTimeAgo(report.reviewedAt, nowMs));
              return (
                <li key={report.file}>
                  <button
                    type="button"
                    data-earlier-review={report.id}
                    title={line}
                    aria-label={`Open review ${line}`}
                    onClick={() => onOpenReport(report)}
                    className={`${ROW} interactive-surface hover:text-foreground`}
                  >
                    <span className="min-w-0 flex-1 truncate">{line}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          <ReportCapNote total={total} />
        </div>
      )}
    </div>
  );
}
