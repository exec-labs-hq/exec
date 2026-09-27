/** Native coding-harness usage projection. It carries reported facts only. */
export type CodingHarnessUsageAccuracy = 'harness_reported' | 'partial' | 'unavailable';

export interface CodingHarnessUsageCost {
  currency: string;
  costUsd: number | null;
  accuracy: CodingHarnessUsageAccuracy;
}

export interface CodingHarnessUsageSummary {
  inputTokens: number;
  outputTokens: number;
  cachedReadTokens: number;
  cachedWriteTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  cost: CodingHarnessUsageCost;
}

export interface CodingHarnessDailyUsage {
  day: string;
  summary: CodingHarnessUsageSummary;
}

export interface CodingHarnessUsageByHarness {
  harnessId: string;
  displayName: string;
  sessionsWithUsage: number;
  summary: CodingHarnessUsageSummary;
  daily: CodingHarnessDailyUsage[];
}

export interface CodingHarnessRepositoryUsage {
  repositoryId: string;
  repositoryName: string;
  summary: CodingHarnessUsageSummary;
  byHarness: CodingHarnessUsageByHarness[];
  daily: CodingHarnessDailyUsage[];
}

export interface CodingHarnessUsageSource {
  harnessId: string;
  displayName: string;
  status: 'available' | 'absent' | 'partial' | 'limited' | 'unavailable';
  recordsRead: number;
  sessionsWithUsage: number;
}

export interface CodingHarnessModelUsage {
  modelId: string;
  displayName: string;
  harnesses: string[];
  sessionsWithUsage: number;
  summary: CodingHarnessUsageSummary;
}

/** Enabled integration evidence included with the usage snapshot. */
export interface CodingHarnessUsageCoverage {
  integrationId: string;
  displayName: string;
  state:
    | 'ready'
    | 'no_local_history'
    | 'no_recent_activity'
    | 'no_matching_project'
    | 'unsupported_history'
    | 'unsupported_version'
    | 'permission_needed'
    | 'partial'
    | 'limited'
    | 'timed_out'
    | 'unavailable';
  recordsExamined: number;
  recordsAdmitted: number;
  recordsOmitted: number;
  stale: boolean;
}

/** Numeric-only local history projection. It never includes transcript text or paths. */
export interface CodingHarnessUsageReport {
  generatedAt: number;
  lookbackDays: number;
  summary: CodingHarnessUsageSummary;
  repositories: CodingHarnessRepositoryUsage[];
  models: CodingHarnessModelUsage[];
  sources: CodingHarnessUsageSource[];
  coverage: CodingHarnessUsageCoverage[];
}
