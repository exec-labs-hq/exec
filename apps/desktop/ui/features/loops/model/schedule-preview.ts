/**
 * Everything the schedule editor needs to describe a pattern, and nothing that
 * decides one.
 *
 * The computer that owns a Loop computes the occurrences it will actually run. These
 * functions exist so a person can see the pattern they are choosing while they
 * choose it, which is the only validation a schedule form can honestly offer.
 * They use the same convention as the store and the API: Monday is bit 0.
 */
import { ALL_WEEKDAYS, type LoopSchedule } from './contracts.js';

/** Monday through Friday, in the same mask the store uses. */
export const WEEKDAY_MASK = 0b001_1111;

export type Frequency = 'daily' | 'weekdays' | 'custom';

export function frequencyOf(weekdays: number): Frequency {
  if (weekdays === ALL_WEEKDAYS) return 'daily';
  if (weekdays === WEEKDAY_MASK) return 'weekdays';
  return 'custom';
}

/** What a frequency choice means as a mask. */
export function applyFrequency(frequency: Frequency, weekdays: number): number {
  if (frequency === 'daily') return ALL_WEEKDAYS;
  if (frequency === 'weekdays') return WEEKDAY_MASK;
  return weekdays;
}

/** Monday is bit 0. `Date.getDay` puts Sunday at 0, hence the rotation. */
export function weekdayIndex(date: Date): number {
  return (date.getDay() + 6) % 7;
}

function hasWeekday(mask: number, index: number): boolean {
  return (mask & (1 << index)) !== 0;
}

export function occursOn(schedule: LoopSchedule, date: Date): boolean {
  return hasWeekday(schedule.weekdays, weekdayIndex(date));
}

export function parseLocalTime(
  localTime: string,
): { hours: number; minutes: number } | null {
  const match = /^([01][0-9]|2[0-3]):([0-5][0-9])$/.exec(localTime);
  if (!match) return null;
  return { hours: Number(match[1]), minutes: Number(match[2]) };
}

export function formatLocalTime(hours: number, minutes: number): string {
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

/** `09:00` as a person says it, for the places that read as a sentence. */
export function spokenTime(localTime: string): string {
  const parts = parseLocalTime(localTime);
  if (!parts) return localTime;
  const at = new Date();
  at.setHours(parts.hours, parts.minutes, 0, 0);
  return at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

/** The next few occurrences after `from`, in the reader's own timezone. */
export function nextOccurrences(
  schedule: LoopSchedule,
  count = 1,
  from: Date = new Date(),
): Date[] {
  const times = schedule.times.map(parseLocalTime);
  if (times.length === 0 || times.some((time) => !time) || schedule.weekdays === 0) return [];
  const found: Date[] = [];
  for (let offset = 0; offset <= 14 && found.length < count; offset += 1) {
    for (const time of times) {
      if (!time || found.length >= count) continue;
      const candidate = new Date(from);
      candidate.setDate(from.getDate() + offset);
      candidate.setHours(time.hours, time.minutes, 0, 0);
      if (candidate.getTime() <= from.getTime()) continue;
      if (!occursOn(schedule, candidate)) continue;
      found.push(candidate);
    }
  }
  return found;
}

/** Six weeks of dates covering `month`, Monday first. */
export function monthMatrix(month: Date): Date[] {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const start = new Date(first);
  start.setDate(first.getDate() - weekdayIndex(first));
  return Array.from({ length: 42 }, (_, index) => {
    const day = new Date(start);
    day.setDate(start.getDate() + index);
    return day;
  });
}

export function isSameDay(left: Date, right: Date): boolean {
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  );
}

/** The zones offered by the timezone control. */
export function timezoneOptions(saved?: string): Array<{ value: string; label: string }> {
  const device = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const all =
    typeof Intl.supportedValuesOf === 'function'
      ? Intl.supportedValuesOf('timeZone')
      : [device];
  const rest = [...new Set(['UTC', ...(saved ? [saved] : []), ...all])].filter((zone) => zone !== device);
  return [
    { value: device, label: `${device} (this computer)` },
    ...rest.map((zone) => ({ value: zone, label: zone })),
  ];
}
