import type {
  CodingHarnessUsageAccuracy,
  CodingHarnessUsageSummary,
} from './contracts.js';
import type { UsageCost, UsageTokenTotals } from './view.js';

export function usageTokens(summary: CodingHarnessUsageSummary): UsageTokenTotals {
  return {
    totalTokens: summary.totalTokens,
    inputTokens: summary.inputTokens,
    outputTokens: summary.outputTokens,
    ...(summary.cachedReadTokens > 0 ? { cacheReadTokens: summary.cachedReadTokens } : {}),
    ...(summary.cachedWriteTokens > 0 ? { cacheWriteTokens: summary.cachedWriteTokens } : {}),
    ...(summary.reasoningTokens > 0 ? { reasoningTokens: summary.reasoningTokens } : {}),
  };
}

export function unavailableCost(): UsageCost {
  return {
    amount: null,
    currency: 'USD',
    state: 'unavailable',
    detail: 'No reliable cost data was recorded in this period.',
  };
}

export function usageCost(summary: CodingHarnessUsageSummary): UsageCost {
  const accuracy = summary.cost.accuracy;
  if (summary.cost.costUsd == null || accuracy === 'unavailable') return unavailableCost();
  if (accuracy === 'partial') {
    return {
      amount: summary.cost.costUsd,
      currency: summary.cost.currency,
      state: 'partial',
      detail: 'Known from some local harness records. Other recorded usage has no reliable cost.',
    };
  }
  return {
    amount: summary.cost.costUsd,
    currency: summary.cost.currency,
    state: 'reported',
    detail: 'Reported by this coding agent. It is not reconciled provider billing.',
  };
}

export function mergeSummary(
  left: CodingHarnessUsageSummary,
  right: CodingHarnessUsageSummary,
): CodingHarnessUsageSummary {
  const accuracy = mergedAccuracy(left.cost, right.cost);
  const hasCost = left.cost.costUsd != null || right.cost.costUsd != null;
  return {
    inputTokens: left.inputTokens + right.inputTokens,
    outputTokens: left.outputTokens + right.outputTokens,
    cachedReadTokens: left.cachedReadTokens + right.cachedReadTokens,
    cachedWriteTokens: left.cachedWriteTokens + right.cachedWriteTokens,
    reasoningTokens: left.reasoningTokens + right.reasoningTokens,
    totalTokens: left.totalTokens + right.totalTokens,
    cost: {
      currency: left.cost.currency,
      costUsd: hasCost ? (left.cost.costUsd ?? 0) + (right.cost.costUsd ?? 0) : null,
      accuracy,
    },
  };
}

function mergedAccuracy(
  left: { accuracy: CodingHarnessUsageAccuracy; costUsd: number | null },
  right: { accuracy: CodingHarnessUsageAccuracy; costUsd: number | null },
): CodingHarnessUsageAccuracy {
  if (left.costUsd == null && right.costUsd == null) return 'unavailable';
  if (
    left.accuracy === 'partial'
    || right.accuracy === 'partial'
    || left.costUsd == null
    || right.costUsd == null
  ) return 'partial';
  return 'harness_reported';
}
