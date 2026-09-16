/** UI-safe view model for coding-usage reporting. */
export type UsagePeriod = 'today' | '7d' | '30d' | '90d';

export type UsageMetric = 'cost' | 'tokens';

export type UsageCurrency = string;

/** A subtotal stays distinct from a reported cost and an unavailable amount. */
export type UsageCostState = 'reported' | 'partial' | 'unavailable';

/** Null amount means unknown, while zero is a real reported result. */
export interface UsageCost {
  amount: number | null;
  currency: UsageCurrency;
  state: UsageCostState;
  detail?: string;
}

export interface UsageTokenTotals {
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  cacheSavings?: UsageCost;
}

export interface UsageProject {
  id: string;
  name: string;
  description?: string;
  cost: UsageCost;
  tokens: UsageTokenTotals;
  harnesses: readonly string[];
}

export interface UsageHarnessDailyContribution {
  harnessId: string;
  displayName: string;
  tokens: number;
  cost: UsageCost;
}

export interface UsageDailyPoint {
  day?: string;
  label: string;
  cost: UsageCost;
  tokens: number;
  harnesses: readonly UsageHarnessDailyContribution[];
}

export interface UsageSourceStatus {
  id: string;
  harness: string;
  state: 'complete' | 'partial' | 'unavailable';
  description: string;
}

export interface UsageHarnessSummary {
  id: string;
  name: string;
  sessionsWithUsage: number;
  cost: UsageCost;
  tokens: UsageTokenTotals;
  sharePercentage: number;
}

export interface UsageModelSummary {
  id: string;
  name: string;
  harnesses: readonly string[];
  sessionsWithUsage: number;
  cost: UsageCost;
  tokens: UsageTokenTotals;
  sharePercentage: number;
}

export interface UsageOverview {
  dateRangeLabel: string;
  cost: UsageCost;
  tokens: UsageTokenTotals;
  daily: readonly UsageDailyPoint[];
  projects: readonly UsageProject[];
  harnesses: readonly UsageHarnessSummary[];
  models?: readonly UsageModelSummary[];
  sources?: readonly UsageSourceStatus[];
  updatedLabel?: string;
}

export interface UsageScope {
  kind: 'all-projects' | 'project';
  projectId?: string;
  projectName?: string;
}
