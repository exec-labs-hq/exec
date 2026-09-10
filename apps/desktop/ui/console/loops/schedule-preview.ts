/**
 * Everything the schedule editor needs to describe a pattern, and nothing that
 * decides one.
 *
 * The computer that owns a Loop computes the occurrences it will actually run. These
 * functions exist so a person can see the pattern they are choosing while they
 * choose it, which is the only validation a schedule form can honestly offer.
 * They use the same convention as the store and the API: Monday is bit 0.
 */
import { ALL_WEEKDAYS, type LoopSchedule } from "../../shared/loop-types.js";
import { hasWeekday } from "./loop-ui.js";

/** Monday through Friday, in the same mask the store uses. */
export const WEEKDAY_MASK = 0b001_1111;

export type Frequency = "daily" | "weekdays" | "custom";

export function frequencyOf(weekdays: number): Frequency {
  if (weekdays === ALL_WEEKDAYS) return "daily";
  if (weekdays === WEEKDAY_MASK) return "weekdays";
  return "custom";
}

/**
 * What a frequency choice means as a mask.
 *
 * Choosing Custom keeps whatever days are already set, because the control is a
 * statement about the pattern and not a command to clear it. An all-days or
 * weekdays selection that is already custom-equal is left alone for the same
 * reason.
 */
export function applyFrequency(frequency: Frequency, weekdays: number): number {
  if (frequency === "daily") return ALL_WEEKDAYS;
  if (frequency === "weekdays") return WEEKDAY_MASK;
  return weekdays;
}

/** Monday is bit 0. `Date.getDay` puts Sunday at 0, hence the rotation. */
export function weekdayIndex(date: Date): number {
  return (date.getDay() + 6) % 7;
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
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

/** `09:00` as a person says it, for the places that read as a sentence. */
export function spokenTime(localTime: string): string {
  const parts = parseLocalTime(localTime);
  if (!parts) return localTime;
  const at = new Date();
  at.setHours(parts.hours, parts.minutes, 0, 0);
  return at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

/**
 * The next few occurrences after `from`, in the reader's own timezone.
 *
 * This is a preview and says so: the owning computer resolves the Loop's declared
 * timezone, including the days where a local time does not exist. Searching a
 * bounded fortnight keeps a schedule with one weekday answerable without a loop
 * that could run forever on an empty mask.
 */
export function nextOccurrences(
  schedule: LoopSchedule,
  count = 1,
  from: Date = new Date(),
): Date[] {
  const time = parseLocalTime(schedule.localTime);
  if (!time || schedule.weekdays === 0) return [];
  const found: Date[] = [];
  for (let offset = 0; offset <= 14 && found.length < count; offset += 1) {
    const candidate = new Date(from);
    candidate.setDate(from.getDate() + offset);
    candidate.setHours(time.hours, time.minutes, 0, 0);
    if (candidate.getTime() <= from.getTime()) continue;
    if (!occursOn(schedule, candidate)) continue;
    found.push(candidate);
  }
  return found;
}

/**
 * Six weeks of dates covering `month`, Monday first.
 *
 * A fixed six-row grid, so switching month never changes the height of the
 * panel underneath it.
 */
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

/**
 * The zones offered by the timezone control.
 *
 * The device's own zone is first and labelled, because it is the only zone we
 * can honestly guess and it is what almost everybody wants. `supportedValuesOf`
 * is absent on older engines, so the device zone alone is a valid list.
 */
export function timezoneOptions(): Array<{ value: string; label: string }> {
  const device = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const all =
    typeof Intl.supportedValuesOf === "function"
      ? Intl.supportedValuesOf("timeZone")
      : [device];
  const rest = all.filter((zone) => zone !== device);
  return [
    { value: device, label: `${device} (this computer)` },
    ...rest.map((zone) => ({ value: zone, label: zone })),
  ];
}
