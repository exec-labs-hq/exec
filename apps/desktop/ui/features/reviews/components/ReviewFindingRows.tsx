import { findingLocation, sortFindings, type ReviewFinding } from '../model/review-report.js';
import { SEVERITY } from './review-severity.js';

/**
 * Findings as one-line table rows for a wide surface: check, severity, title,
 * and location on the right, open findings first. Long titles truncate and
 * keep their full text in a tooltip. Read-only.
 */
export function ReviewFindingRows({ findings }: { findings: readonly ReviewFinding[] }): React.JSX.Element {
  if (findings.length === 0) {
    return <p className="m-0 px-3.5 py-2.5 type-hint normal-case tracking-normal text-muted-foreground">No findings.</p>;
  }
  return (
    <ul className="m-0 list-none divide-y divide-border p-0">
      {sortFindings(findings).map((finding) => <FindingRow key={finding.id} finding={finding} />)}
    </ul>
  );
}

function FindingRow({ finding }: { finding: ReviewFinding }): React.JSX.Element {
  const severity = SEVERITY[finding.severity];
  const location = findingLocation(finding);
  return (
    <li data-review-finding={finding.id} className="flex min-w-0 items-center gap-2.5 px-3.5 py-2 text-[12px] leading-4">
      {/* The same read-only check the plan checklists use. */}
      <span aria-hidden="true" className="exec-doc-check shrink-0" data-checked={finding.resolved} />
      <span className="sr-only">{finding.resolved ? 'Resolved: ' : 'Open: '}</span>
      <span className={`w-14 shrink-0 font-medium ${finding.resolved ? 'text-muted-foreground' : severity.tone}`}>
        {severity.label}
      </span>
      <span
        className={`min-w-0 flex-1 truncate ${finding.resolved ? 'text-muted-foreground' : 'text-foreground'}`}
        title={finding.title}
      >
        {finding.title}
      </span>
      {location !== null && (
        <span className="min-w-0 max-w-[40%] shrink truncate text-right text-[11.5px] text-muted-foreground" title={location}>
          {location}
        </span>
      )}
    </li>
  );
}
