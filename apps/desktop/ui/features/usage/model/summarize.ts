import type { CodingHarnessUsageReport, UsageBucket } from './contracts.js';

export type UsageMetric = 'tokens' | 'cost';

/** One figure per axis, so a row, a day, and the grand total all share a shape. */
export interface UsageAmount {
  /** Tokens processed: uncached input + cache read + cache write + output. */
  tokens: number;
  costUsd: number;
  unpricedTokens: number;
}

export interface UsageTotals extends UsageAmount {
  uncachedInputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
}

export interface UsageRow extends UsageAmount {
  id: string;
  name: string;
  harnessId?: string;
}

export interface UsageDay {
  day: string;
  total: UsageAmount;
  /** Per-harness share of this day, in the order of `UsageSummary.harnesses`. */
  segments: ReadonlyArray<UsageAmount & { harnessId: string }>;
}

/** Harnesses whose read was incomplete, by display name. */
export interface UsageNotices {
  partial: string[];
  failed: string[];
}

export interface UsageSummary {
  totals: UsageTotals;
  days: UsageDay[];
  harnesses: UsageRow[];
  models: UsageRow[];
  notices: UsageNotices;
  hasUsage: boolean;
  /** Date of the price snapshot behind every estimated cost. */
  pricingAsOf: string;
}

export const emptyAmount = (): UsageAmount => ({ tokens: 0, costUsd: 0, unpricedTokens: 0 });

export function processedTokens(bucket: UsageBucket): number {
  const { uncachedInputTokens, cacheReadTokens, cacheWriteTokens, outputTokens } = bucket.tokens;
  return uncachedInputTokens + cacheReadTokens + cacheWriteTokens + outputTokens;
}

export function amountValue(amount: UsageAmount, metric: UsageMetric): number {
  return metric === 'tokens' ? amount.tokens : amount.costUsd;
}

function addTo(amount: UsageAmount, bucket: UsageBucket): void {
  amount.tokens += processedTokens(bucket);
  amount.costUsd += bucket.costUsd;
  amount.unpricedTokens += bucket.unpricedTokens;
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** Every local day of the window, oldest first, so quiet days still show. */
export function windowDays(generatedAt: number, lookbackDays: number): string[] {
  const today = new Date(generatedAt * 1000);
  return Array.from({ length: lookbackDays }, (_, index) => {
    const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (lookbackDays - 1 - index));
    return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
  });
}

function rank(rows: UsageRow[]): UsageRow[] {
  return rows.sort((left, right) => right.tokens - left.tokens || left.name.localeCompare(right.name));
}

/** Folds the native buckets into every figure the page shows. Pure. */
export function summarizeUsage(report: CodingHarnessUsageReport): UsageSummary {
  const names = new Map(report.harnesses.map((harness) => [harness.harnessId, harness.displayName]));
  const totals: UsageTotals = { ...emptyAmount(), uncachedInputTokens: 0, cacheReadTokens: 0, outputTokens: 0 };
  const harnesses = new Map<string, UsageRow>();
  const models = new Map<string, UsageRow>();
  const perDay = new Map<string, Map<string, UsageAmount>>();

  for (const bucket of report.buckets) {
    addTo(totals, bucket);
    totals.uncachedInputTokens += bucket.tokens.uncachedInputTokens + bucket.tokens.cacheWriteTokens;
    totals.cacheReadTokens += bucket.tokens.cacheReadTokens;
    totals.outputTokens += bucket.tokens.outputTokens;

    const harness = harnesses.get(bucket.harnessId)
      ?? { id: bucket.harnessId, name: names.get(bucket.harnessId) ?? bucket.harnessId, ...emptyAmount() };
    addTo(harness, bucket);
    harnesses.set(bucket.harnessId, harness);

    const model = models.get(bucket.model) ?? { id: bucket.model, name: bucket.model, ...emptyAmount() };
    addTo(model, bucket);
    models.set(bucket.model, model);

    const day = perDay.get(bucket.day) ?? new Map<string, UsageAmount>();
    const segment = day.get(bucket.harnessId) ?? emptyAmount();
    addTo(segment, bucket);
    day.set(bucket.harnessId, segment);
    perDay.set(bucket.day, day);
  }

  const rankedHarnesses = rank([...harnesses.values()]);
  const days = windowDays(report.generatedAt, report.lookbackDays).map((day): UsageDay => {
    const segments = rankedHarnesses.flatMap((harness) => {
      const amount = perDay.get(day)?.get(harness.id);
      return amount ? [{ harnessId: harness.id, ...amount }] : [];
    });
    const total = emptyAmount();
    for (const segment of segments) {
      total.tokens += segment.tokens;
      total.costUsd += segment.costUsd;
      total.unpricedTokens += segment.unpricedTokens;
    }
    return { day, total, segments };
  });

  const namesWith = (status: string): string[] => report.harnesses
    .filter((harness) => harness.status === status)
    .map((harness) => harness.displayName);

  return {
    totals,
    days,
    harnesses: rankedHarnesses,
    models: rank([...models.values()]),
    notices: { partial: namesWith('partial'), failed: namesWith('failed') },
    hasUsage: totals.tokens > 0,
    pricingAsOf: report.pricingAsOf,
  };
}
