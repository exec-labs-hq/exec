import type { LoopSchedule } from './contracts.js';

export function scheduleSummary(schedule: LoopSchedule | null): string {
  if (!schedule) return 'Manual';
  const at = timesPhrase(schedule.times);
  if (schedule.weekdays === 0b111_1111) return `Daily at ${at}`;
  if (schedule.weekdays === 0b001_1111) return `Weekdays at ${at}`;
  const labels = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
  const names = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const chosen = [0, 1, 2, 3, 4, 5, 6].filter((index) => (schedule.weekdays & (1 << index)) !== 0);
  if (chosen.length === 1) return `${names[chosen[0] ?? 0]}s at ${at}`;
  return `${chosen.map((index) => labels[index]).join(' ')} at ${at}`;
}

/** `09:00`, `09:00 and 17:00`, `07:00, 13:00 and 18:00`. */
export function timesPhrase(times: string[]): string {
  if (times.length < 2) return times[0] ?? '';
  return `${times.slice(0, -1).join(', ')} and ${times[times.length - 1]}`;
}

const WEEKDAY_LABELS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
const WEEKDAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export function weekdayLabel(index: number): string {
  return WEEKDAY_LABELS[index] ?? '';
}

export function weekdayName(index: number): string {
  return WEEKDAY_NAMES[index] ?? '';
}

export function hasWeekday(mask: number, index: number): boolean {
  return (mask & (1 << index)) !== 0;
}

export function toggleWeekday(mask: number, index: number): number {
  return mask ^ (1 << index);
}
