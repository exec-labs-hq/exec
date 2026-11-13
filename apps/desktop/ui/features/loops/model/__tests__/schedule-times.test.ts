import { describe, expect, it } from 'vitest';

import { draftProblem, emptyDraft, shortestIntervalSeconds } from '../loop-configuration.js';
import { scheduleSummary } from '../loop-presentation.js';
import { nextOccurrences } from '../schedule-preview.js';
import { addTime, normalizeTimes, removeTime, replaceTime } from '../schedule-times.js';

const draft = (times: string[], timeLimitSeconds = 3600) => ({
  ...emptyDraft('repo', 'Keep CI green'),
  name: 'Nightly',
  schedule: { ...emptyDraft().schedule, times },
  timeLimitSeconds,
});

describe('schedule times', () => {
  it('keeps one spelling: earliest first, each once', () => {
    expect(normalizeTimes(['13:00', '07:00', '13:00'])).toEqual(['07:00', '13:00']);
    expect(replaceTime(['07:00', '13:00'], 0, '15:00')).toEqual(['13:00', '15:00']);
  });

  it('adds the next free hour and never goes past six', () => {
    expect(addTime(['09:00'])).toEqual(['09:00', '10:00']);
    expect(addTime(['23:00'])).toEqual(['00:00', '23:00']);
    const six = ['01:00', '02:00', '03:00', '04:00', '05:00', '06:00'];
    expect(addTime(six)).toEqual(six);
  });

  it('never removes the last time', () => {
    expect(removeTime(['09:00'], 0)).toEqual(['09:00']);
    expect(removeTime(['09:00', '10:00'], 0)).toEqual(['10:00']);
  });

  it('describes several times in one sentence', () => {
    const schedule = { ...emptyDraft().schedule, times: ['07:00', '13:00', '18:00'] };
    expect(scheduleSummary(schedule)).toBe('Daily at 07:00, 13:00 and 18:00');
  });

  it('measures the smallest gap across the whole week, wrap included', () => {
    expect(shortestIntervalSeconds(0b111_1111, ['07:00', '13:00', '18:00'])).toBe(5 * 3600);
    expect(shortestIntervalSeconds(0b111_1111, ['01:00', '23:00'])).toBe(2 * 3600);
    expect(shortestIntervalSeconds(0b001_1111, ['09:00', '17:00'])).toBe(8 * 3600);
  });

  it('refuses a time limit that crowds the next time, with the ten minute margin', () => {
    expect(draftProblem(draft(['09:00', '10:00'], 3000))).toBeNull();
    expect(draftProblem(draft(['09:00', '10:00'], 3100))).toMatch(/Shorten the time limit/);
  });

  it('lists upcoming occurrences across several times in order', () => {
    const from = new Date(2026, 2, 2, 8, 0, 0);
    const found = nextOccurrences({ ...emptyDraft().schedule, times: ['07:00', '13:00'] }, 3, from);
    expect(found.map((date) => `${date.getDate()} ${date.getHours()}`)).toEqual(['2 13', '3 7', '3 13']);
  });

  it('resolves upcoming occurrences in schedule.timezone rather than device timezone', () => {
    const from = new Date('2026-11-11T08:30:00.000Z');
    const utcNext = nextOccurrences({ weekdays: 0b111_1111, times: ['09:00'], timezone: 'UTC' }, 1, from);
    expect(utcNext[0]?.toISOString()).toBe('2026-11-11T09:00:00.000Z');

    const nyNext = nextOccurrences({ weekdays: 0b111_1111, times: ['09:00'], timezone: 'America/New_York' }, 1, from);
    expect(nyNext[0]?.toISOString()).toBe('2026-11-11T14:00:00.000Z');

    const tokyoNext = nextOccurrences({ weekdays: 0b111_1111, times: ['09:00'], timezone: 'Asia/Tokyo' }, 1, from);
    expect(tokyoNext[0]?.toISOString()).toBe('2026-11-12T00:00:00.000Z');

    // Spring-forward nonexistent local time (2026-03-08 02:30 in America/New_York) is skipped.
    const dstGap = nextOccurrences(
      { weekdays: 0b111_1111, times: ['02:30'], timezone: 'America/New_York' },
      1,
      new Date('2026-03-08T06:00:00.000Z'),
    );
    expect(dstGap[0]?.toISOString()).toBe('2026-03-09T06:30:00.000Z');
  });
});
