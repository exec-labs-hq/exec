import { expect, test } from 'vitest';
import { botActivityStamp } from '../model/bot-rows.js';

const NOW = new Date(2026, 10, 30, 15, 0).getTime();
const at = (daysAgo: number, hour = 9) => new Date(2026, 10, 30 - daysAgo, hour, 5).getTime();

test('activity stamps are a clock time today, then Yesterday, a weekday, and a short date', () => {
  expect(botActivityStamp(at(0), NOW)).toMatch(/9:05/);
  expect(botActivityStamp(at(1), NOW)).toBe('Yesterday');
  expect(botActivityStamp(at(3), NOW)).toBe(new Date(at(3)).toLocaleDateString(undefined, { weekday: 'short' }));
  expect(botActivityStamp(at(20), NOW)).toBe(new Date(at(20)).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }));
});

test('second-resolution timestamps are read as seconds', () => {
  expect(botActivityStamp(Math.floor(at(1) / 1000), NOW)).toBe('Yesterday');
});
