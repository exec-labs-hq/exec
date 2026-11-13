import { formatLocalTime, parseLocalTime } from './schedule-preview.js';
import { normalizeTimes } from './schedule-times.js';

const DAY_BITS: Readonly<Record<string, number>> = {
  mon: 0, monday: 0, tue: 1, tuesday: 1, wed: 2, wednesday: 2,
  thu: 3, thursday: 3, fri: 4, friday: 4, sat: 5, saturday: 5, sun: 6, sunday: 6,
};

/** Spoken abbreviations map to DST-aware IANA zones. */
const ZONE_ALIASES: Readonly<Record<string, string>> = {
  utc: 'UTC', gmt: 'UTC', ist: 'Asia/Kolkata', jst: 'Asia/Tokyo',
  est: 'America/New_York', edt: 'America/New_York',
  cst: 'America/Chicago', cdt: 'America/Chicago',
  mst: 'America/Denver', mdt: 'America/Denver',
  pst: 'America/Los_Angeles', pdt: 'America/Los_Angeles',
  bst: 'Europe/London', cet: 'Europe/Paris', cest: 'Europe/Paris',
};

function normalizeClock(raw: string): string | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(raw.trim());
  if (!match) return null;
  const candidate = formatLocalTime(Number(match[1]), Number(match[2]));
  return parseLocalTime(candidate) ? candidate : null;
}

/** Spoken HH:MM values, earliest first and each once; null when any is invalid. */
export function spokenTimes(raw: readonly string[] | undefined): string[] | null | undefined {
  if (!raw) return undefined;
  const clocks = raw.map(normalizeClock);
  return clocks.some((item) => item === null) ? null : normalizeTimes(clocks as string[]);
}

/** A canonical IANA name, or null for anything the scheduler would refuse. */
export function resolveZone(raw?: string): string | null {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  if (/^[+-]\d/.test(trimmed) || /^(utc|gmt)[+-]/i.test(trimmed)) return null;
  const candidate = ZONE_ALIASES[trimmed.toLowerCase()] ?? trimmed;
  try {
    const resolved = new Intl.DateTimeFormat(undefined, { timeZone: candidate }).resolvedOptions().timeZone;
    const known = [...Object.values(ZONE_ALIASES), ...Intl.supportedValuesOf('timeZone')];
    return known.find((zone) => zone.toLowerCase() === candidate.toLowerCase()) ?? resolved;
  } catch {
    return null;
  }
}

/** A day bitmask, null when none were spoken, or -1 when one is unknown. */
export function parseWeekdays(days?: readonly string[]): number | null {
  if (!days || days.length === 0) return null;
  let mask = 0;
  for (const day of days) {
    const bit = DAY_BITS[day.trim().toLowerCase()];
    if (bit === undefined) return -1;
    mask |= 1 << bit;
  }
  return mask;
}

export function loopName(spoken: string | undefined, described: string, goal: string): string {
  const firstWords = goal.split(/\s+/).filter(Boolean).slice(0, 6).join(' ');
  return (spoken?.trim() || described || firstWords || 'Loop').slice(0, 200);
}
