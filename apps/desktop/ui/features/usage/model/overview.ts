import type { CodingHarnessUsageReport } from './contracts.js';
import { usageCoverage } from './coverage.js';
import { updatedLabel, usageDateRangeLabel } from './dates.js';
import { aggregateDaily, calendarDailyPoints, collectHarnessDaily } from './daily.js';
import { aggregateHarnessSummaries } from './harnesses.js';
import { unavailableCost, usageCost, usageTokens } from './summary.js';
import type { UsageOverview, UsagePeriod, UsageScope, UsageTokenTotals } from './view.js';

export function emptyUsageOverview(period: UsagePeriod): UsageOverview {
  return {
    dateRangeLabel: usageDateRangeLabel(period, Math.floor(Date.now() / 1_000)),
    cost: unavailableCost(),
    tokens: emptyTokens(),
    daily: [],
    projects: [],
    harnesses: [],
    models: [],
    sources: [],
  };
}

export function usageOverviewFromReport(
  report: CodingHarnessUsageReport,
  period: UsagePeriod,
  scope: UsageScope,
): UsageOverview {
  const selected = scope.kind === 'project' && scope.projectId
    ? report.repositories.find((repository) => repository.repositoryId === scope.projectId) ?? null
    : null;
  if (scope.kind === 'project' && scope.projectId && selected === null) {
    return {
      ...emptyUsageOverview(period),
      dateRangeLabel: usageDateRangeLabel(period, report.generatedAt),
      sources: report.coverage.map(usageCoverage),
      updatedLabel: updatedLabel(report.generatedAt),
    };
  }

  const targetRepositories = selected ? [selected] : report.repositories;
  const entries = selected?.daily ?? aggregateDaily(report.repositories);
  const daily = calendarDailyPoints(entries, collectHarnessDaily(targetRepositories), period, report.generatedAt);
  const totalTokens = (selected?.summary ?? report.summary).totalTokens;
  const models = (report.models ?? []).map((model) => ({
    id: model.modelId,
    name: model.displayName,
    harnesses: model.harnesses,
    sessionsWithUsage: model.sessionsWithUsage,
    cost: usageCost(model.summary),
    tokens: usageTokens(model.summary),
    sharePercentage: totalTokens > 0
      ? Math.min(100, Math.round((model.summary.totalTokens / totalTokens) * 100))
      : 0,
  }));
  const projects = selected
    ? selected.byHarness.map((harness) => ({
      id: harness.harnessId,
      name: harness.displayName,
      description: `${harness.sessionsWithUsage} recorded ${harness.sessionsWithUsage === 1 ? 'session' : 'sessions'}`,
      cost: usageCost(harness.summary),
      tokens: usageTokens(harness.summary),
      harnesses: [harness.displayName],
    }))
    : report.repositories.map((repository) => ({
      id: repository.repositoryId,
      name: repository.repositoryName,
      cost: usageCost(repository.summary),
      tokens: usageTokens(repository.summary),
      harnesses: repository.byHarness.map((harness) => harness.displayName),
    }));

  return {
    dateRangeLabel: usageDateRangeLabel(period, report.generatedAt),
    cost: usageCost(selected?.summary ?? report.summary),
    tokens: usageTokens(selected?.summary ?? report.summary),
    daily,
    projects,
    harnesses: aggregateHarnessSummaries(targetRepositories, totalTokens),
    models,
    sources: report.coverage.map(usageCoverage),
    updatedLabel: updatedLabel(report.generatedAt),
  };
}

function emptyTokens(): UsageTokenTotals {
  return { totalTokens: 0, inputTokens: 0, outputTokens: 0 };
}
