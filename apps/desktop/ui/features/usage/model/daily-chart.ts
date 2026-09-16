import type { UsageDailyPoint, UsageHarnessSummary, UsageMetric } from './view.js';

export interface UsageChartPoint extends UsageDailyPoint {
  value: number | null;
}

export function availableChartHarnesses(
  points: readonly UsageDailyPoint[],
  harnesses?: readonly UsageHarnessSummary[],
): Array<{ id: string; name: string }> {
  if (harnesses && harnesses.length > 0) {
    return harnesses.map((harness) => ({ id: harness.id, name: harness.name }));
  }
  const seen = new Map<string, string>();
  for (const point of points) {
    for (const harness of point.harnesses) {
      if (!seen.has(harness.harnessId)) seen.set(harness.harnessId, harness.displayName);
    }
  }
  return [...seen.entries()].map(([id, name]) => ({ id, name }));
}

export function chartPointsFor(
  points: readonly UsageDailyPoint[],
  metric: UsageMetric,
  selectedHarnessId: string | null,
): UsageChartPoint[] {
  return points.map((point) => ({
    ...point,
    value: selectedHarnessId === null
      ? metricValue(point.tokens, point.cost, metric)
      : selectedMetricValue(point, metric, selectedHarnessId),
  }));
}

export function chartLayout(pointCount: number): {
  isPeriodShort: boolean;
  isPeriodMedium: boolean;
  isPeriodLong: boolean;
  containerWidthClass: string;
  columnMaxWidth: string;
  columnGapClass: string;
} {
  const isPeriodShort = pointCount <= 7;
  const isPeriodMedium = pointCount > 7 && pointCount <= 31;
  const isPeriodLong = pointCount > 31;
  return {
    isPeriodShort,
    isPeriodMedium,
    isPeriodLong,
    containerWidthClass: isPeriodShort ? 'max-w-[580px] mx-auto w-full' : 'w-full',
    columnMaxWidth: isPeriodShort
      ? 'max-w-[46px] sm:max-w-[52px]'
      : isPeriodMedium ? 'max-w-[14px] sm:max-w-[18px]' : 'max-w-[5px] sm:max-w-[6px]',
    columnGapClass: isPeriodShort ? 'gap-2.5 sm:gap-4' : isPeriodMedium ? 'gap-1 sm:gap-1.5' : 'gap-[1px]',
  };
}

export function formatFullDay(day: string): string {
  const value = new Date(`${day}T12:00:00`);
  return Number.isNaN(value.getTime())
    ? day
    : new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' }).format(value);
}

export function formatShortWeekday(day?: string, fallback?: string): string {
  if (day) {
    const value = new Date(`${day}T12:00:00`);
    if (!Number.isNaN(value.getTime())) return new Intl.DateTimeFormat(undefined, { weekday: 'short' }).format(value);
  }
  return fallback ? fallback.split(' ')[0] ?? '' : '';
}

export function formatDayNumber(day?: string, fallback?: string): string {
  if (day) {
    const value = new Date(`${day}T12:00:00`);
    if (!Number.isNaN(value.getTime())) return String(value.getDate());
  }
  return fallback ? fallback.split(' ')[1] ?? '' : '';
}

function selectedMetricValue(point: UsageDailyPoint, metric: UsageMetric, harnessId: string): number | null {
  const match = point.harnesses.find((harness) => harness.harnessId === harnessId);
  return match ? metricValue(match.tokens, match.cost, metric) : 0;
}

function metricValue(
  tokens: number,
  cost: { state: 'reported' | 'partial' | 'unavailable'; amount: number | null },
  metric: UsageMetric,
): number | null {
  return metric === 'tokens'
    ? Math.max(0, tokens)
    : cost.state === 'unavailable' || cost.amount === null ? null : Math.max(0, cost.amount);
}
