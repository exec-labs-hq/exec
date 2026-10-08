import { expect, test } from 'vitest';

import { formatCost, formatDay, formatShare, formatTokens } from '../format.js';

test('tokens compact to B, M, and K without losing small counts', () => {
  expect(formatTokens(842)).toBe('842');
  expect(formatTokens(12_500)).toBe('12.5K');
  expect(formatTokens(340_000_000)).toBe('340M');
  expect(formatTokens(2_398_074_272)).toBe('2.4B');
  expect(formatTokens(-5)).toBe('0');
  expect(formatTokens(Number.NaN)).toBe('0');
});

test('cost is exact when small, rounded when large, and marked when it is a lower bound', () => {
  expect(formatCost(0)).toBe('$0.00');
  expect(formatCost(0.004)).toBe('<$0.01');
  expect(formatCost(12.5)).toBe('$12.50');
  expect(formatCost(629.06)).toBe('$629');
  expect(formatCost(12_345)).toBe('$12.3K');
  expect(formatCost(629.06, true)).toBe('$629+');
  expect(formatCost(0, true)).toBe('$0.00+');
});

test('a local day formats without a timezone shift', () => {
  expect(formatDay('2026-10-06')).toBe(new Date(2026, 9, 6).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }));
  expect(formatDay('garbage')).toBe('garbage');
});

test('a share is never 0% for something that exists', () => {
  expect(formatShare(0, 100)).toBe('0%');
  expect(formatShare(1, 1000)).toBe('<1%');
  expect(formatShare(1, 3)).toBe('33%');
  expect(formatShare(5, 0)).toBe('0%');
});
