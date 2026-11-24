import { expect, test } from 'vitest';

import {
  currentReview,
  planAttention,
  planDefaultTab,
  planEditorFile,
  planFileTitle,
  planKindBadge,
  planMeta,
  planNextStep,
  planProgress,
  planReviewAttention,
  planState,
  planTabs,
} from '../model/plan-presentation.js';
import { planFile, planItem } from './plan-fixtures.js';

test('a card only calls out what needs a person', () => {
  expect(planAttention(planItem({ lane: 'planned' }))).toBe('Awaiting approval');
  expect(planAttention(planItem({ lane: 'drafting', invalidReason: 'x' }))).toBe('Invalid header');
  for (const lane of ['drafting', 'approved', 'building', 'done'] as const) {
    expect(planAttention(planItem({ lane }))).toBeNull();
  }
});

test('the kind badge is hidden for the common case', () => {
  expect(planKindBadge(planItem())).toBeNull();
  expect(planKindBadge(planItem({ kind: 'decision' }))).toBe('Decision');
});

test('the meta parts and next step follow the plan state', () => {
  expect(planMeta(planItem({ lane: 'building', kind: 'bug' }))).toEqual({ id: 'EXE-42', kind: 'Bug', status: { label: 'Building', tone: 'neutral' } });
  expect(planNextStep(planItem({ lane: 'building', checklistDone: 2, checklistTotal: 5 }))).toBe('2 of 5 checklist items done.');
  expect(planNextStep(planItem({ lane: 'building' }))).toBe('The agent is building this plan.');
  expect(planNextStep(planItem({ lane: 'approved' }))).toBe('Approved and ready to start.');
});

test('review guidance reflects whether a report exists', () => {
  expect(planNextStep(planItem({ lane: 'reviewing' }))).toBe('Work is ready for review.');
  const latestReview = { id: 'r', reviewedAt: '2026-10-02T14:05:00Z', openCount: 0, totalCount: 0 };
  expect(planNextStep(planItem({ lane: 'reviewing', latestReview }))).toBe('Read the latest report in Reviews.');
});

test('pre-handoff and earlier-pass reviews stay in history without driving active review state', () => {
  const preHandoff = planItem({
    lane: 'reviewing',
    updatedAt: '2026-10-02T14:10:00Z',
    latestReview: { id: 'pre', reviewedAt: '2026-10-02T14:00:00Z', openCount: 2, totalCount: 2 },
  });
  expect(planReviewAttention(preHandoff)).toBeNull();
  expect(planNextStep(preHandoff)).toBe('Work is ready for review.');
  expect(planTabs(preHandoff).at(-1)).toEqual({ id: 'reviews', label: 'Reviews', hint: null, count: null });
  expect(currentReview(preHandoff)).toBeNull();
  expect(planDefaultTab(preHandoff)).toBe('overview');

  const secondPassOpen = planItem({
    lane: 'reviewing',
    updatedAt: '2026-10-02T14:20:00Z',
    latestReview: { id: 'pass-1', reviewedAt: '2026-10-02T14:05:00Z', openCount: 1, totalCount: 1 },
  });
  const secondPassClean = planItem({
    lane: 'reviewing',
    updatedAt: '2026-10-02T14:20:00Z',
    latestReview: { id: 'pass-1', reviewedAt: '2026-10-02T14:05:00Z', openCount: 0, totalCount: 1 },
  });
  expect(planReviewAttention(secondPassOpen)).toBeNull();
  expect(planReviewAttention(secondPassClean)).toBeNull();
  expect(planNextStep(secondPassOpen)).toBe('Work is ready for review.');
  expect(planNextStep(secondPassClean)).toBe('Work is ready for review.');
  expect(planTabs(secondPassOpen).at(-1)).toEqual({ id: 'reviews', label: 'Reviews', hint: null, count: null });
  expect(currentReview(secondPassOpen)).toBeNull();
  expect(planDefaultTab(secondPassOpen)).toBe('overview');
  expect(planDefaultTab(secondPassClean)).toBe('overview');
});

test('fresh, equal-timestamp, and malformed-header reviews remain current', () => {
  const freshClean = planItem({
    lane: 'reviewing',
    updatedAt: '2026-10-02T14:20:00Z',
    latestReview: { id: 'pass-2', reviewedAt: '2026-10-02T14:25:00Z', openCount: 0, totalCount: 2 },
  });
  expect(currentReview(freshClean)).toEqual(freshClean.latestReview);
  expect(planReviewAttention(freshClean)).toBeNull();
  expect(planState(freshClean)).toEqual({ label: 'In review', tone: 'neutral' });
  expect(planDefaultTab(freshClean)).toBe('reviews');
  expect(planNextStep(freshClean)).toBe('Read the latest report in Reviews.');
  expect(planTabs(freshClean).at(-1)).toEqual({ id: 'reviews', label: 'Reviews', hint: null, count: null });

  const equalTimestamp = planItem({
    lane: 'reviewing',
    updatedAt: '2026-10-02T14:20:00Z',
    latestReview: { id: 'same-sec', reviewedAt: '2026-10-02T14:20:00Z', openCount: 1, totalCount: 2 },
  });
  expect(currentReview(equalTimestamp)).toEqual(equalTimestamp.latestReview);
  expect(planReviewAttention(equalTimestamp)).toBe('1 open finding');
  expect(planDefaultTab(equalTimestamp)).toBe('reviews');
  expect(planTabs(equalTimestamp).at(-1)?.count).toBe(1);

  const malformed = planItem({
    lane: 'drafting',
    invalidReason: 'Missing updated timestamp',
    updatedAt: '',
    latestReview: { id: 'fallback', reviewedAt: '2026-10-02T14:00:00Z', openCount: 2, totalCount: 2 },
  });
  expect(currentReview(malformed)).toEqual(malformed.latestReview);
  expect(planReviewAttention(malformed)).toBe('2 open findings');
});

test('a planned card without a chat gives a repository-based approval step', () => {
  expect(planNextStep(planItem({ lane: 'planned', threadId: null, workspaceThreadId: null })))
    .toBe('To approve, set the status to "approved" in plan.md in the repository.');
});

test('files read as people name them, and the editor opens the active file or plan.md', () => {
  const tech = planFile({ name: 'technical-prd-01-port.md', label: 'Tech PRD 1', topic: 'Port' });
  const item = planItem({ files: [planFile(), tech] });

  expect(planFileTitle(tech)).toBe('Tech PRD 1 · Port');
  expect(planFileTitle(planFile())).toBe('Plan');
  expect(planTabs(item).map((tab) => [tab.id, tab.label, tab.hint])).toEqual([
    ['overview', 'Overview', null],
    ['plan.md', 'Plan', 'plan.md'],
    ['technical-prd-01-port.md', 'Tech PRD 1', 'technical-prd-01-port.md'],
  ]);
  expect(planEditorFile(item, 'technical-prd-01-port.md')).toBe('technical-prd-01-port.md');
  expect(planEditorFile(item, 'overview')).toBe('plan.md');
  expect(planEditorFile(item, 'gone.md')).toBe('plan.md');
});

test('progress is a bounded whole percent', () => {
  expect(planProgress(0, 0)).toBe(0);
  expect(planProgress(1, 3)).toBe(33);
  expect(planProgress(9, 3)).toBe(100);
});
