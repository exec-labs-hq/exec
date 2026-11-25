import {
  wireArray,
  wireCount,
  wireFlag,
  wireNullableCount,
  wireNullableText,
  wireOneOf,
  wireRecord,
  wireText,
} from '../../../platform/tauri/wire.js';

/**
 * A review report as Exec reads it from `.exec/reviews/<id>.md`. A finding
 * location is a repository-relative file path, never a checkout path.
 */

export type ReviewSeverity = 'high' | 'medium' | 'low';

/** The most reports a list call returns; the desktop host caps at the same number. */
export const MAX_LISTED_REPORTS = 20;

/** Shown when a list hit the cap, so a missing old report is not a mystery. */
export const REPORT_CAP_NOTE = `Showing the ${MAX_LISTED_REPORTS} newest`;

export const REVIEW_SEVERITIES: readonly ReviewSeverity[] = ['high', 'medium', 'low'];

export interface ReviewFinding {
  /** `R1` */
  id: string;
  severity: ReviewSeverity;
  title: string;
  resolved: boolean;
  path: string | null;
  line: number | null;
}

export interface ReviewReport {
  /** `<id>.md` under `.exec/reviews/`. */
  file: string;
  id: string;
  revision: string;
  /** Why the file is not a valid report. When set, the fields below are empty. */
  invalidReason: string | null;
  planFolder: string | null;
  reviewer: string;
  reviewedAt: string;
  summary: string;
  openCount: number;
  findings: ReviewFinding[];
}

/** The newest review of one plan, as its board card shows it. */
export interface ReviewDigest {
  id: string;
  reviewedAt: string;
  openCount: number;
  totalCount: number;
}

export interface WorkspaceReviews {
  /** The plan the workspace's chat is building, or null. */
  planFolder: string | null;
  /** Newest first. */
  reports: ReviewReport[];
}

export function decodeWorkspaceReviews(value: unknown): WorkspaceReviews {
  const result = wireRecord(value, 'Workspace reviews');
  return {
    planFolder: wireNullableText(result.plan_folder, 'plan_folder'),
    reports: wireArray(result.reports, 'reports').map(decodeReport),
  };
}

export function decodePlanReviews(value: unknown): ReviewReport[] {
  return wireArray(wireRecord(value, 'Plan reviews').reports, 'reports').map(decodeReport);
}

export function decodeReviewDigest(value: unknown): ReviewDigest {
  const digest = wireRecord(value, 'Review digest');
  return {
    id: wireText(digest.id, 'id'),
    reviewedAt: wireText(digest.reviewed_at, 'reviewed_at'),
    openCount: wireCount(digest.open_count, 'open_count'),
    totalCount: wireCount(digest.total_count, 'total_count'),
  };
}

function decodeReport(value: unknown): ReviewReport {
  const report = wireRecord(value, 'Review report');
  return {
    file: wireText(report.file, 'file'),
    id: wireText(report.id, 'id'),
    revision: wireText(report.revision, 'revision'),
    invalidReason: wireNullableText(report.invalid_reason, 'invalid_reason'),
    planFolder: wireNullableText(report.plan_folder, 'plan_folder'),
    reviewer: wireText(report.reviewer, 'reviewer'),
    reviewedAt: wireText(report.reviewed_at, 'reviewed_at'),
    summary: wireText(report.summary, 'summary'),
    openCount: wireCount(report.open_count, 'open_count'),
    findings: wireArray(report.findings, 'findings').map(decodeFinding),
  };
}

function decodeFinding(value: unknown): ReviewFinding {
  const finding = wireRecord(value, 'Review finding');
  return {
    id: wireText(finding.id, 'id'),
    severity: wireOneOf(finding.severity, REVIEW_SEVERITIES, 'severity'),
    title: wireText(finding.title, 'title'),
    resolved: wireFlag(finding.resolved, 'resolved'),
    path: wireNullableText(finding.path, 'path'),
    line: wireNullableCount(finding.line, 'line'),
  };
}

/** `1 open finding`, `3 open findings`, or `No open findings`. */
export function openFindingsLabel(openCount: number): string {
  if (openCount === 0) return 'No open findings';
  return `${openCount} open finding${openCount === 1 ? '' : 's'}`;
}

/** `src/session.ts:42`, or just the path. Null when the finding has none. */
export function findingLocation(finding: ReviewFinding): string | null {
  if (finding.path === null) return null;
  return finding.line === null ? finding.path : `${finding.path}:${finding.line}`;
}

/** Open findings before resolved ones; each group by severity, then in file order. */
export function sortFindings(findings: readonly ReviewFinding[]): ReviewFinding[] {
  const rank = (finding: ReviewFinding): number =>
    (finding.resolved ? REVIEW_SEVERITIES.length : 0) + REVIEW_SEVERITIES.indexOf(finding.severity);
  return findings
    .map((finding, index) => ({ finding, index }))
    .sort((a, b) => rank(a.finding) - rank(b.finding) || a.index - b.index)
    .map(({ finding }) => finding);
}

/** The newest valid report about `planFolder` (null: about no plan). */
export function previousReview(reports: readonly ReviewReport[], planFolder: string | null): ReviewReport | null {
  return reports.find((report) => report.invalidReason === null && report.planFolder === planFolder) ?? null;
}

/** `1 earlier review`, `3 earlier reviews`. */
export function earlierReviewsLabel(count: number): string {
  return `${count} earlier review${count === 1 ? '' : 's'}`;
}

/** `2d ago - Claude Code / Opus 4 - 1 open`; a broken report says `Needs a fix`. */
export function reportSummaryLine(report: ReviewReport, ago: string): string {
  const state = report.invalidReason === null ? `${report.openCount} open` : 'Needs a fix';
  return [report.invalidReason === null ? ago : null, report.invalidReason === null ? report.reviewer : report.file, state]
    .filter((part): part is string => Boolean(part))
    .join(' - ');
}
