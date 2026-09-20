import type { LoopSchedule } from './contracts.js';

export function scheduleSummary(schedule: LoopSchedule): string {
  if (schedule.weekdays === 0b111_1111) return `Daily at ${schedule.localTime}`;
  if (schedule.weekdays === 0b001_1111) return `Weekdays at ${schedule.localTime}`;
  const labels = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
  const names = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const chosen = [0, 1, 2, 3, 4, 5, 6].filter((index) => (schedule.weekdays & (1 << index)) !== 0);
  if (chosen.length === 1) return `${names[chosen[0] ?? 0]}s at ${schedule.localTime}`;
  return `${chosen.map((index) => labels[index]).join(' ')} at ${schedule.localTime}`;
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
