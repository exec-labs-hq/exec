export type UsagePeriod = '7d' | '30d' | '90d';

export const DEFAULT_USAGE_PERIOD: UsagePeriod = '30d';

export const USAGE_PERIODS: ReadonlyArray<{ value: UsagePeriod; label: string; days: number }> = [
  { value: '7d', label: '7 days', days: 7 },
  { value: '30d', label: '30 days', days: 30 },
  { value: '90d', label: '90 days', days: 90 },
];

export function usagePeriodDays(period: UsagePeriod): number {
  return USAGE_PERIODS.find((option) => option.value === period)?.days ?? 30;
}
