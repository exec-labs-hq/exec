import type { UsageMetric, UsagePeriod } from './view.js';

export type UsageBreakdownKind = 'projects' | 'harnesses' | 'models';

export const PERIOD_OPTIONS: ReadonlyArray<{ value: UsagePeriod; label: string }> = [
  { value: 'today', label: 'Today' },
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: '90d', label: '90 days' },
];

export const METRIC_OPTIONS: ReadonlyArray<{ value: UsageMetric; label: string }> = [
  { value: 'cost', label: 'Cost' },
  { value: 'tokens', label: 'Tokens' },
];

export const BREAKDOWN_OPTIONS: ReadonlyArray<{ value: UsageBreakdownKind; label: string }> = [
  { value: 'projects', label: 'Projects' },
  { value: 'harnesses', label: 'Harnesses' },
  { value: 'models', label: 'Models' },
];
