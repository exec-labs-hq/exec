import { describe, expect, test } from 'vitest';

import { MAX_REVIEWER_CHARS, newReviewReportId, reviewerLabel, reviewPrompt } from '../review-request.js';

describe('reviewPrompt', () => {
  test('names the skill, the report id, the plan, the previous review, and the reviewer', () => {
    expect(reviewPrompt({
      reportId: '20261003-143015-k3x9',
      planFolder: 'EXE-12-login-token',
      previousReportId: '20261002-091500-p7q2',
      reviewer: 'Codex / GPT-5 / High',
    })).toBe([
      'Review the changes in this worktree. Use the exec-reviewer-guide skill.',
      '',
      'Report id: 20261003-143015-k3x9',
      'Plan: EXE-12-login-token',
      'Previous review: 20261002-091500-p7q2',
      'Reviewer: Codex / GPT-5 / High',
    ].join('\n'));
  });

  test('a review of no plan says none, and an unknown previous review is left for the skill to find', () => {
    const prompt = reviewPrompt({ reportId: 'id', planFolder: null, previousReportId: null, reviewer: 'Codex' });
    expect(prompt).toContain('Plan: none');
    expect(prompt).not.toContain('Previous review');
  });
});

test('report ids are sortable UTC times with a short random suffix', () => {
  const at = new Date(Date.UTC(2026, 9, 3, 4, 5, 6));
  expect(newReviewReportId(at, () => new Uint8Array([0, 25, 26, 35]))).toBe('20261003-040506-az09');
  expect(newReviewReportId(at)).toMatch(/^20261003-040506-[a-z0-9]{4}$/);
});

test('the reviewer label drops empty parts and fits the report format', () => {
  expect(reviewerLabel(['Codex', null, ' ', 'High'])).toBe('Codex / High');
  expect(reviewerLabel([])).toBe('Coding agent');
  expect(Array.from(reviewerLabel(['x'.repeat(200)])).length).toBe(MAX_REVIEWER_CHARS);
});
