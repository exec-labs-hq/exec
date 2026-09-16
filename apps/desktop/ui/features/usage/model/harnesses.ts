import type { CodingHarnessRepositoryUsage, CodingHarnessUsageSummary } from './contracts.js';
import { mergeSummary, usageCost, usageTokens } from './summary.js';
import type { UsageHarnessSummary } from './view.js';

export function aggregateHarnessSummaries(
  repositories: readonly CodingHarnessRepositoryUsage[],
  totalTokens: number,
): UsageHarnessSummary[] {
  const map = new Map<string, {
    displayName: string;
    sessionsWithUsage: number;
    summary: CodingHarnessUsageSummary;
  }>();

  for (const repository of repositories) {
    for (const harness of repository.byHarness) {
      const existing = map.get(harness.harnessId);
      if (existing) {
        existing.sessionsWithUsage += harness.sessionsWithUsage;
        existing.summary = mergeSummary(existing.summary, harness.summary);
      } else {
        map.set(harness.harnessId, {
          displayName: harness.displayName,
          sessionsWithUsage: harness.sessionsWithUsage,
          summary: harness.summary,
        });
      }
    }
  }

  return [...map.entries()]
    .map(([harnessId, item]) => {
      const tokens = usageTokens(item.summary);
      return {
        id: harnessId,
        name: item.displayName,
        sessionsWithUsage: item.sessionsWithUsage,
        cost: usageCost(item.summary),
        tokens,
        sharePercentage: totalTokens > 0
          ? Math.min(100, Math.round((tokens.totalTokens / totalTokens) * 100))
          : 0,
      };
    })
    .sort((left, right) => right.tokens.totalTokens - left.tokens.totalTokens);
}
