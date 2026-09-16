import type { UsagePeriod } from './view.js';

const PERIOD_DAYS: Record<UsagePeriod, number> = {
  today: 1,
  '7d': 7,
  '30d': 30,
  '90d': 90,
};

export function usageLookbackDays(period: UsagePeriod): number {
  return PERIOD_DAYS[period];
}

export function updatedLabel(generatedAt: number): string {
  return `Updated ${new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(generatedAt * 1_000))}`;
}

export function usageDateRangeLabel(period: UsagePeriod, generatedAt: number): string {
  const end = new Date(generatedAt * 1_000);
  if (period === 'today') {
    const formatter = new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
    return `Today · ${formatter.format(end)}`;
  }
  const start = new Date(end);
  start.setDate(start.getDate() - (usageLookbackDays(period) - 1));
  const formatter = new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: start.getFullYear() === end.getFullYear() ? undefined : 'numeric',
  });
  return `${formatter.format(start)} - ${formatter.format(end)}, ${end.getFullYear()}`;
}

export function formatUsageDay(day: string): string {
  // A date-only value is already the collector's calendar day. Noon avoids a
  // timezone offset moving its display into the previous local day.
  const value = new Date(`${day}T12:00:00`);
  return Number.isNaN(value.getTime())
    ? day
    : new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(value);
}
