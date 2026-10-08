import { expect, test } from 'vitest';

import { summarizeUsage, windowDays } from '../summarize.js';
import { bucket, NOON, report } from './fixtures.js';

test('processed tokens are the disjoint parts, with reasoning never added on top', () => {
  const summary = summarizeUsage(report({
    buckets: [bucket({ day: '2026-10-08', harnessId: 'codex', model: 'gpt-5.2-codex' })],
  }));
  expect(summary.totals.tokens).toBe(10 + 60 + 5 + 25);
  expect(summary.totals).toMatchObject({ uncachedInputTokens: 15, cacheReadTokens: 60, outputTokens: 25 });
});

test('every day of the window is present, oldest first, quiet days included', () => {
  expect(windowDays(NOON, 3)).toEqual(['2026-10-06', '2026-10-07', '2026-10-08']);
  const summary = summarizeUsage(report({
    buckets: [bucket({ day: '2026-10-07', harnessId: 'codex', model: 'm' })],
  }));
  expect(summary.days.map((day) => [day.day, day.total.tokens])).toEqual([
    ['2026-10-06', 0],
    ['2026-10-07', 100],
    ['2026-10-08', 0],
  ]);
});

test('window days follow the month boundary', () => {
  const march = Math.floor(new Date(2026, 2, 2, 12).getTime() / 1000);
  expect(windowDays(march, 3)).toEqual(['2026-02-28', '2026-03-01', '2026-03-02']);
});

test('one day splits into segments per harness, largest harness first', () => {
  const summary = summarizeUsage(report({
    buckets: [
      bucket({ day: '2026-10-08', harnessId: 'pi', model: 'a', tokens: { uncachedInputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 1, reasoningTokens: 0 } }),
      bucket({ day: '2026-10-08', harnessId: 'codex', model: 'b' }),
      bucket({ day: '2026-10-08', harnessId: 'codex', model: 'c' }),
    ],
  }));
  const today = summary.days[2]!;
  expect(today.segments.map((segment) => segment.harnessId)).toEqual(['codex', 'pi']);
  expect(today.total.tokens).toBe(200 + 2);
  expect(summary.harnesses.map((row) => [row.name, row.tokens])).toEqual([['Codex', 200], ['Pi', 2]]);
});

test('models merge across harnesses and days', () => {
  const summary = summarizeUsage(report({
    buckets: [
      bucket({ day: '2026-10-07', harnessId: 'codex', model: 'shared' }),
      bucket({ day: '2026-10-08', harnessId: 'pi', model: 'shared' }),
      bucket({ day: '2026-10-08', harnessId: 'pi', model: 'other', costUsd: 9 }),
    ],
  }));
  expect(summary.models.find((row) => row.id === 'shared')).toMatchObject({ tokens: 200, costUsd: 3 });
  expect(summary.totals.costUsd).toBe(12);
});

test('unpriced tokens stay out of cost and are carried to every level', () => {
  const summary = summarizeUsage(report({
    buckets: [bucket({ day: '2026-10-08', harnessId: 'codex', model: 'm', costUsd: 0, unpricedTokens: 100 })],
  }));
  expect(summary.totals.unpricedTokens).toBe(100);
  expect(summary.harnesses[0]?.unpricedTokens).toBe(100);
  expect(summary.days[2]?.total.unpricedTokens).toBe(100);
});

test('only incomplete harnesses are flagged, and a harness with no history is not', () => {
  const summary = summarizeUsage(report({
    harnesses: [
      { harnessId: 'a', displayName: 'A', status: 'partial' },
      { harnessId: 'b', displayName: 'B', status: 'failed' },
      { harnessId: 'c', displayName: 'C', status: 'missing' },
      { harnessId: 'd', displayName: 'D', status: 'ok' },
    ],
  }));
  expect(summary.notices).toEqual({ partial: ['A'], failed: ['B'] });
  expect(summary.hasUsage).toBe(false);
});

test('a harness missing from the status list still gets a row named by its id', () => {
  const summary = summarizeUsage(report({
    buckets: [bucket({ day: '2026-10-08', harnessId: 'new_agent', model: 'm' })],
  }));
  expect(summary.harnesses[0]?.name).toBe('new_agent');
});
