/**
 * The UI contract for coding-usage reporting.
 *
 * These shapes intentionally distinguish a cost a provider reported from a
 * subtotal and from a total that cannot be priced safely. View code must never
 * infer a dollar amount from an absent value.
 */

/** The time window the caller has loaded. */
export type UsagePeriod = 'today' | '7d' | '30d' | '90d';

/** The chart can always render tokens, even where a provider does not expose cost. */
export type UsageMetric = 'cost' | 'tokens';

/** ISO-4217 codes are strings because the selected provider can bill in any currency. */
export type UsageCurrency = string;

/**
 * How much trust the product can place in `amount`.
 *
 * `partial` means the value excludes at least one source with recorded tokens,
 * so the UI remains honest instead of presenting an apparently complete total.
 */
export type UsageCostState = 'reported' | 'partial' | 'unavailable';

/** A cost is nullable by design - zero is a real result, not an unknown result. */
export interface UsageCost {
  amount: number | null;
  currency: UsageCurrency;
  state: UsageCostState;
  /** Short provenance the UI can show beneath a cost, such as "Provider billing". */
  detail?: string;
}

/**
 * Normalized token fields.  Optional cache and reasoning fields are omitted
 * when a harness does not publish them; they must not be fabricated as zero.
 */
export interface UsageTokenTotals {
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  /** A provider-reported saving. It is absent when it cannot be proven. */
  cacheSavings?: UsageCost;
}

/** One repository in the global project breakdown. */
export interface UsageProject {
  id: string;
  name: string;
  /** A concise path or source note, not a worktree breakdown. */
  description?: string;
  cost: UsageCost;
  tokens: UsageTokenTotals;
  /** Harness names contributing to this repository in the selected period. */
  harnesses: readonly string[];
}

/** One harness contribution to a single calendar day. */
export interface UsageHarnessDailyContribution {
  harnessId: string;
  displayName: string;
  tokens: number;
  cost: UsageCost;
}

/** One daily aggregate in the currently selected period. */
export interface UsageDailyPoint {
  /** Full ISO date YYYY-MM-DD for stable identification. */
  day?: string;
  /** Display label, usually a local calendar day such as "Sep 9". */
  label: string;
  /** Cost total in the same currency as the enclosing overview, if known. */
  cost: UsageCost;
  tokens: number;
  /** Individual harness contributions on this calendar day. */
  harnesses: readonly UsageHarnessDailyContribution[];
}

/** Read-only source health for the detailed Settings page. */
export interface UsageSourceStatus {
  id: string;
  harness: string;
  /** What this source currently contributes. */
  state: 'complete' | 'partial' | 'unavailable';
  description: string;
}

/** Aggregate metrics for one coding harness across the loaded scope. */
export interface UsageHarnessSummary {
  id: string;
  name: string;
  sessionsWithUsage: number;
  cost: UsageCost;
  tokens: UsageTokenTotals;
  /** Percentage share of total usage (0-100). */
  sharePercentage: number;
}

/** Aggregate metrics for one AI model across the loaded scope. */
export interface UsageModelSummary {
  id: string;
  name: string;
  harnesses: readonly string[];
  sessionsWithUsage: number;
  cost: UsageCost;
  tokens: UsageTokenTotals;
  /** Percentage share of total usage (0-100). */
  sharePercentage: number;
}

/** Data already aggregated for either all repositories or one selected repository. */
export interface UsageOverview {
  /** Human-readable selected date range, for example "Sep 3 - Sep 9, 2026". */
  dateRangeLabel: string;
  cost: UsageCost;
  tokens: UsageTokenTotals;
  daily: readonly UsageDailyPoint[];
  projects: readonly UsageProject[];
  /** Breakdown by coding harness across the active scope. */
  harnesses: readonly UsageHarnessSummary[];
  /** Breakdown by model across the active scope. */
  models?: readonly UsageModelSummary[];
  sources?: readonly UsageSourceStatus[];
  /** Freshness belongs to the data source, not a client-side clock. */
  updatedLabel?: string;
}

/**
 * A global usage view lists repositories.  A repository-scoped view retains the
 * same shell but its rows may be supplied as per-harness project entries.
 */
export interface UsageScope {
  kind: 'all-projects' | 'project';
  projectId?: string;
  projectName?: string;
}
