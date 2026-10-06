import { MAX_TIMES_PER_DAY } from './contracts.js';
import { formatLocalTime, parseLocalTime } from './schedule-preview.js';

const toMinutes = (time: string): number => {
  const parts = parseLocalTime(time);
  return parts ? parts.hours * 60 + parts.minutes : 0;
};

/** One spelling for a list of times: earliest first, each once. */
export function normalizeTimes(times: string[]): string[] {
  return [...new Set(times)].sort((left, right) => toMinutes(left) - toMinutes(right));
}

/** The next free hour after the last time, or the first free hour of the day. */
export function addTime(times: string[]): string[] {
  if (times.length >= MAX_TIMES_PER_DAY) return times;
  const taken = new Set(times);
  const last = times.length ? toMinutes(times[times.length - 1]!) : 8 * 60;
  for (let step = 1; step <= 24; step += 1) {
    const minutes = (last + step * 60) % (24 * 60);
    const candidate = formatLocalTime(Math.floor(minutes / 60), minutes % 60);
    if (!taken.has(candidate)) return normalizeTimes([...times, candidate]);
  }
  return times;
}

export function removeTime(times: string[], index: number): string[] {
  return times.length > 1 ? times.filter((_, at) => at !== index) : times;
}

export function replaceTime(times: string[], index: number, value: string): string[] {
  return normalizeTimes(times.map((time, at) => (at === index ? value : time)));
}
