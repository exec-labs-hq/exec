import { expect, test } from 'vitest';

import {
  decodeReviewDigest,
  decodeWorkspaceReviews,
  findingLocation,
  openFindingsLabel,
  previousReview,
  sortFindings,
  type ReviewFinding,
  type ReviewReport,
} from '../review-report.js';

const wireReport = {
  file: '20261003-143015-ab12.md',
  id: '20261003-143015-ab12',
  revision: 'r1',
  invalid_reason: null,
  plan_folder: 'EXE-12-login-token',
  reviewer: 'Codex / GPT-5 / High',
  reviewed_at: '2026-10-03T14:30:15Z',
  summary: 'One open finding.',
  open_count: 1,
  findings: [
    { id: 'R1', severity: 'high', title: 'Token never expires', resolved: false, path: 'src/session.ts', line: 42 },
    { id: 'R2', severity: 'low', title: 'Unused import', resolved: true, path: null, line: null },
  ],
};

function finding(id: string, severity: ReviewFinding['severity'], resolved: boolean): ReviewFinding {
  return { id, severity, title: id, resolved, path: null, line: null };
}

function report(id: string, planFolder: string | null, invalidReason: string | null = null): ReviewReport {
  return {
    file: `${id}.md`, id, revision: 'r', invalidReason, planFolder, reviewer: '', reviewedAt: '', summary: '',
    openCount: 0, findings: [],
  };
}

test('a workspace response decodes to camelCase and rejects a wrong shape', () => {
  const reviews = decodeWorkspaceReviews({ plan_folder: 'EXE-12-login-token', reports: [wireReport] });

  expect(reviews.planFolder).toBe('EXE-12-login-token');
  expect(reviews.reports[0]).toMatchObject({ openCount: 1, reviewedAt: '2026-10-03T14:30:15Z' });
  expect(reviews.reports[0]!.findings[0]).toEqual({
    id: 'R1', severity: 'high', title: 'Token never expires', resolved: false, path: 'src/session.ts', line: 42,
  });
  expect(() => decodeWorkspaceReviews({ plan_folder: null, reports: [{ ...wireReport, open_count: -1 }] }))
    .toThrow('open_count is malformed.');
  expect(() => decodeWorkspaceReviews({
    plan_folder: null,
    reports: [{ ...wireReport, findings: [{ ...wireReport.findings[0], severity: 'urgent' }] }],
  })).toThrow('severity is malformed.');
  expect(decodeReviewDigest({ id: 'x', reviewed_at: '', open_count: 2, total_count: 3 }))
    .toEqual({ id: 'x', reviewedAt: '', openCount: 2, totalCount: 3 });
});

test('open findings come first by severity, then resolved ones, each stable', () => {
  const sorted = sortFindings([
    finding('R1', 'low', false),
    finding('R2', 'high', true),
    finding('R3', 'high', false),
    finding('R4', 'low', false),
    finding('R5', 'medium', false),
  ]);

  expect(sorted.map((entry) => entry.id)).toEqual(['R3', 'R5', 'R1', 'R4', 'R2']);
});

test('labels and locations read the way a person says them', () => {
  expect(openFindingsLabel(0)).toBe('No open findings');
  expect(openFindingsLabel(1)).toBe('1 open finding');
  expect(openFindingsLabel(3)).toBe('3 open findings');
  expect(findingLocation({ ...finding('R1', 'low', false), path: 'a.ts', line: 7 })).toBe('a.ts:7');
  expect(findingLocation({ ...finding('R1', 'low', false), path: 'a.ts' })).toBe('a.ts');
  expect(findingLocation(finding('R1', 'low', false))).toBeNull();
});

test('the previous review is the newest valid one about the same plan', () => {
  const reports = [
    report('4', 'EXE-1-a', 'broken'),
    report('3', 'EXE-2-b'),
    report('2', 'EXE-1-a'),
    report('1', null),
  ];

  expect(previousReview(reports, 'EXE-1-a')?.id).toBe('2');
  expect(previousReview(reports, null)?.id).toBe('1');
  expect(previousReview(reports, 'EXE-9-z')).toBeNull();
});
