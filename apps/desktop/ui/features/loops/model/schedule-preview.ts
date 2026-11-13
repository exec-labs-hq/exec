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

const FORMATTERS = new Map<string, Intl.DateTimeFormat>();

function zoneFormatter(timezone: string): Intl.DateTimeFormat | null {
  const cached = FORMATTERS.get(timezone);
  if (cached) return cached;
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    FORMATTERS.set(timezone, formatter);
    return formatter;
  } catch {
    return null;
  }
}

function zonedParts(
  ms: number,
  formatter: Intl.DateTimeFormat,
): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
  let year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0;
  for (const part of formatter.formatToParts(new Date(ms))) {
    if (part.type === 'year') year = Number(part.value);
    else if (part.type === 'month') month = Number(part.value);
    else if (part.type === 'day') day = Number(part.value);
    else if (part.type === 'hour') hour = Number(part.value) % 24;
    else if (part.type === 'minute') minute = Number(part.value);
    else if (part.type === 'second') second = Number(part.value);
  }
  return { year, month, day, hour, minute, second };
}

function addUtcDays(
  year: number,
  month: number,
  day: number,
  offset: number,
): { year: number; month: number; day: number; weekday: number } {
  const d = new Date(Date.UTC(year, month - 1, day + offset));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    weekday: (d.getUTCDay() + 6) % 7,
  };
}

function instantOn(
  formatter: Intl.DateTimeFormat,
  year: number,
  month: number,
  day: number,
  hours: number,
  minutes: number,
): Date | null {
  const guess = Date.UTC(year, month - 1, day, hours, minutes, 0, 0);
  const offsetAt = (probe: number): number => {
    const p = zonedParts(probe, formatter);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(probe / 1000) * 1000;
  };
  const candidates = [
    guess - offsetAt(guess - 6 * 3_600_000),
    guess - offsetAt(guess),
    guess - offsetAt(guess + 6 * 3_600_000),
  ].sort((a, b) => a - b);
  for (const ms of candidates) {
    const p = zonedParts(ms, formatter);
    if (p.year === year && p.month === month && p.day === day && p.hour === hours && p.minute === minutes && p.second === 0) {
      return new Date(ms);
    }
  }
  return null;
}

export function occursOn(schedule: LoopSchedule, date: Date): boolean {
  const formatter = zoneFormatter(schedule.timezone);
  if (!formatter) return hasWeekday(schedule.weekdays, weekdayIndex(date));
  const parts = zonedParts(date.getTime(), formatter);
  const { weekday } = addUtcDays(parts.year, parts.month, parts.day, 0);
  return hasWeekday(schedule.weekdays, weekday);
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

/** The next few occurrences after `from`, resolved in `schedule.timezone`. */
export function nextOccurrences(
  schedule: LoopSchedule,
  count = 1,
  from: Date = new Date(),
): Date[] {
  const parsed = schedule.times.map(parseLocalTime);
  if (parsed.length === 0 || parsed.some((time) => !time) || schedule.weekdays === 0) return [];
  const formatter = zoneFormatter(schedule.timezone);
  if (!formatter) return [];
  const times = (parsed as Array<{ hours: number; minutes: number }>)
    .slice()
    .sort((a, b) => a.hours * 60 + a.minutes - (b.hours * 60 + b.minutes));
  const start = zonedParts(from.getTime(), formatter);
  const found: Date[] = [];
  for (let offset = 0; offset <= 14 && found.length < count; offset += 1) {
    const date = addUtcDays(start.year, start.month, start.day, offset);
    if (!hasWeekday(schedule.weekdays, date.weekday)) continue;
    for (const time of times) {
      if (found.length >= count) break;
      const candidate = instantOn(formatter, date.year, date.month, date.day, time.hours, time.minutes);
      if (!candidate || candidate.getTime() <= from.getTime()) continue;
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
