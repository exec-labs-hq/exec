import { expect, test } from 'vitest';
import type { PersonalWorkRow } from '../personal-types.js';
import { personalWorkSummary } from '../personal-work-summary.js';

const row = (label: string, tone: PersonalWorkRow['tone'], needsAnswer = false): PersonalWorkRow => ({ workerId: label, presentationId: label,
  depth: 0, title: label, label, tone, cause: null, canStop: false, canRetry: false, canSteer: false, needsAnswer, generation: 1,
  questions: [], results: [], missing: [] });

test('only a verified Ready counts as ready; partial and report-less work are counted separately', () => {
  const rows = [row('Ready', 'success'), row('Partly finished', 'warning'), row('Finished without a report', 'neutral'), row('Working', 'active')];
  expect(personalWorkSummary(rows)).toBe('1 working, 1 ready, 1 partly finished, 1 finished without a report');
});

test('needs-you, waiting and stopped work keep their own plain buckets', () => {
  const rows = [row('Needs your answer', 'warning', true), row('Waiting for Comparison', 'neutral'), row('Stopped', 'neutral'), row('Could not finish', 'danger')];
  expect(personalWorkSummary(rows)).toBe('1 needs you, 1 waiting, 2 stopped or failed');
});
