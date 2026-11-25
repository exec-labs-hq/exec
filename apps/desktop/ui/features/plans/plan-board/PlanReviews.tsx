import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { useId, useState } from 'react';

import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { IconAction } from '../../../components/IconAction.js';
import { ChevronDownGlyph, ChevronRightGlyph, OpenRefGlyph } from '../../../components/icons/index.js';
import { formatTimeAgo } from '../../../components/time-ago.js';
import {
  ReportCapNote,
  ReviewFindingRows,
  reportSummaryLine,
  usePlanReviews,
  type ReviewReport,
} from '../../reviews/public.js';
import { SettingsGroup } from '../../settings/public.js';

/** Opens a report in the editor; null when the plan has no workspace to open it in. */
type OpenReport = ((report: ReviewReport) => void) | null;

/**
 * Every review that names this plan, newest first. The newest is open and is
 * what the card counts; earlier ones are one line each and expand in place.
 * The pane around this scrolls, and the list stops at the newest 20.
 */
export function PlanReviews({
  repositoryId,
  folder,
  nowMs,
  editorBusy = false,
  onOpenReport,
}: {
  repositoryId: string;
  folder: string;
  nowMs: number;
  editorBusy?: boolean;
  onOpenReport: OpenReport;
}): React.JSX.Element {
  const reviews = usePlanReviews(repositoryId, folder);
  const reports = reviews.data;

  if (reports === null) {
    return reviews.status === 'error'
      ? (
        <>
          <ErrorNotice
            title="Couldn't load the reviews."
            action={{ label: 'Try again', onClick: () => reviews.refresh() }}
          />
          <div className="flex justify-center py-6">
            <Button label="Try again" variant="secondary" size="sm" onClick={() => void reviews.refresh()} />
          </div>
        </>
      )
      : <p role="status" className="m-0 py-6 text-center text-[12px] text-muted-foreground">Loading</p>;
  }
  if (reports.length === 0) {
    return <p className="m-0 py-6 text-center text-[12px] text-muted-foreground">No reviews name this plan yet.</p>;
  }
  const [latest, ...earlier] = reports;
  return (
    <div data-plan-reviews className="[&>section:first-child]:mt-0">
      <SettingsGroup title="Latest review" note={findingCounts(latest!)}>
        <ReportHeader report={latest!} nowMs={nowMs} disabled={editorBusy} onOpenReport={onOpenReport} />
        {latest!.invalidReason === null && <ReviewFindingRows findings={latest!.findings} />}
      </SettingsGroup>
      {earlier.length > 0 && (
        <SettingsGroup title="Earlier reviews" note={`${earlier.length}`}>
          {earlier.map((report) => (
            <EarlierReview key={report.file} report={report} nowMs={nowMs} disabled={editorBusy} onOpenReport={onOpenReport} />
          ))}
        </SettingsGroup>
      )}
      <div className="px-1 pt-2"><ReportCapNote total={reports.length} /></div>
    </div>
  );
}

function findingCounts(report: ReviewReport): string | undefined {
  if (report.invalidReason !== null) return undefined;
  const resolved = report.findings.length - report.openCount;
  return `${report.openCount} open · ${resolved} resolved`;
}

/** When, who, and the summary, with the open-in-editor action on the right. */
function ReportHeader({ report, nowMs, disabled, onOpenReport }: {
  report: ReviewReport;
  nowMs: number;
  disabled: boolean;
  onOpenReport: OpenReport;
}): React.JSX.Element {
  const meta = [formatTimeAgo(report.reviewedAt, nowMs), report.reviewer].filter(Boolean).join(' · ');
  return (
    <div data-review-report={report.id} className="flex items-start gap-3 px-3.5 py-2.5">
      <div className="min-w-0 flex-1">
        {report.invalidReason === null
          ? (
            <>
              <p className="m-0 truncate type-hint normal-case tracking-normal text-muted-foreground" title={meta}>{meta}</p>
              <p className="m-0 mt-0.5 line-clamp-2 text-[12px] leading-[17px] text-foreground">{report.summary}</p>
            </>
          )
          : (
            <>
              <ErrorNotice title={`${report.file} needs a fix.`} description={`${report.invalidReason}.`} />
              <p className="m-0 truncate text-[12px] leading-[17px] text-muted-foreground">{report.file}</p>
            </>
          )}
      </div>
      <OpenReportAction report={report} disabled={disabled} onOpenReport={onOpenReport} />
    </div>
  );
}

function OpenReportAction({ report, disabled, onOpenReport }: {
  report: ReviewReport;
  disabled: boolean;
  onOpenReport: OpenReport;
}): React.JSX.Element | null {
  if (onOpenReport === null) return null;
  return <IconAction label="Open review in editor" icon={OpenRefGlyph} disabled={disabled} onClick={() => onOpenReport(report)} />;
}

function EarlierReview({ report, nowMs, disabled, onOpenReport }: {
  report: ReviewReport;
  nowMs: number;
  disabled: boolean;
  onOpenReport: OpenReport;
}): React.JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const bodyId = useId();
  const line = reportSummaryLine(report, formatTimeAgo(report.reviewedAt, nowMs));
  return (
    <div data-earlier-review={report.id}>
      <div className="flex items-center gap-1 py-0.5 pl-1.5 pr-3.5">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={bodyId}
          onClick={() => setExpanded((value) => !value)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-sm px-2 py-1 text-left text-[12px] text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
        >
          <Icon icon={expanded ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" />
          <span className="min-w-0 flex-1 truncate" title={line}>{line}</span>
        </button>
        <OpenReportAction report={report} disabled={disabled} onOpenReport={onOpenReport} />
      </div>
      {expanded && (
        <div id={bodyId} className="divide-y divide-border border-t border-border">
          {report.invalidReason === null
            ? (
              <>
                <p className="m-0 px-3.5 py-2 text-[12px] leading-[17px] text-foreground">{report.summary}</p>
                <ReviewFindingRows findings={report.findings} />
              </>
            )
            : (
              <ErrorNotice title={`${report.file} needs a fix.`} description={`${report.invalidReason}.`} />
            )}
        </div>
      )}
    </div>
  );
}
