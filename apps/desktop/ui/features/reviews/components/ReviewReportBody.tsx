import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { formatTimeAgo } from '../../../components/time-ago.js';
import {
  findingLocation,
  sortFindings,
  type ReviewFinding,
  type ReviewReport,
} from '../model/review-report.js';
import { SEVERITY } from './review-severity.js';

/**
 * One review report: when and by whom, its summary, then its findings with
 * open ones first. Read-only. With `onOpenPath`, a finding that names a file
 * opens it.
 */
export function ReviewReportBody({
  report,
  nowMs,
  onOpenPath,
}: {
  report: ReviewReport;
  nowMs: number;
  /** Open a finding's repository-relative file. */
  onOpenPath?: (path: string) => void;
}): React.JSX.Element | null {
  if (report.invalidReason !== null) {
    return (
      <>
        <ErrorNotice
          title={`${report.file} has a problem.`}
          description={`${report.invalidReason}.`}
        />
        <p className="m-0 text-[12px] text-muted-foreground">Review report unavailable.</p>
      </>
    );
  }
  const meta = [formatTimeAgo(report.reviewedAt, nowMs), report.reviewer].filter(Boolean).join(' - ');
  return (
    <div data-review-report={report.id} className="flex flex-col gap-1.5">
      <p className="m-0 truncate text-[11.5px] leading-4 text-muted-foreground" title={meta}>{meta}</p>
      <p className="m-0 line-clamp-3 text-[12px] leading-[17px] text-foreground">{report.summary}</p>
      {report.findings.length === 0
        ? <p className="m-0 text-[12px] text-muted-foreground">No findings.</p>
        : (
          <ul className="m-0 flex list-none flex-col p-0">
            {sortFindings(report.findings).map((finding) => (
              <li key={finding.id}>
                <FindingRow finding={finding} onOpenPath={onOpenPath} />
              </li>
            ))}
          </ul>
        )}
    </div>
  );
}

function FindingRow({
  finding,
  onOpenPath,
}: {
  finding: ReviewFinding;
  onOpenPath?: (path: string) => void;
}): React.JSX.Element {
  const severity = SEVERITY[finding.severity];
  const location = findingLocation(finding);
  const content = (
    <>
      {/* The same read-only check the plan checklists use. */}
      <span aria-hidden="true" className="exec-doc-check mt-px shrink-0" data-checked={finding.resolved} />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className={finding.resolved ? 'text-muted-foreground' : 'text-foreground'}>
          <span className="sr-only">{finding.resolved ? 'Resolved: ' : 'Open: '}</span>
          <span className={`font-medium ${finding.resolved ? '' : severity.tone}`}>{severity.label}</span>
          {` ${finding.title}`}
        </span>
        {location !== null && (
          <span className="truncate text-[11.5px] text-muted-foreground" title={location}>{location}</span>
        )}
      </span>
    </>
  );
  const rowClass = 'flex w-full items-start gap-2 rounded-compact-control px-1.5 py-1 text-left text-[12px] leading-4';
  const path = finding.path;
  if (onOpenPath === undefined || path === null) {
    return <div data-review-finding={finding.id} className={rowClass}>{content}</div>;
  }
  return (
    <button
      type="button"
      data-review-finding={finding.id}
      aria-label={`Open ${location}: ${finding.title}`}
      onClick={() => onOpenPath(path)}
      className={`${rowClass} cursor-pointer transition-colors duration-(--duration-fast) interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70`}
    >
      {content}
    </button>
  );
}
