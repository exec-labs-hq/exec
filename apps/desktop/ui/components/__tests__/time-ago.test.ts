import { expect, test } from 'vitest';

import { formatTimeAgo } from '../time-ago.js';

test('times read as relative, then as a date', () => {
  const now = Date.parse('2026-10-02T14:00:00Z');
  expect(formatTimeAgo('2026-10-02T13:59:30Z', now)).toBe('just now');
  expect(formatTimeAgo('2026-10-02T13:55:00Z', now)).toBe('5m ago');
  expect(formatTimeAgo('2026-10-02T11:00:00Z', now)).toBe('3h ago');
  expect(formatTimeAgo('2026-09-30T14:00:00Z', now)).toBe('2d ago');
  expect(formatTimeAgo('2026-09-02T14:00:00Z', now)).toBe('Sep 2');
  expect(formatTimeAgo('', now)).toBe('');
});
