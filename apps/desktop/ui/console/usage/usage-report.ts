/**
 * Converts the numeric-only native usage projection into the Console's visual
 * model.  This is intentionally the only client-side aggregation point: UI
 * components receive a finished view model and never inspect provider files.
 */
import type {
  CodingHarnessDailyUsage,
  CodingHarnessRepositoryUsage,
  CodingHarnessUsageAccuracy,
  CodingHarnessUsageReport,
  CodingHarnessUsageSource,
  CodingHarnessUsageSummary,
} from '../../shared/ipc.js';
import type {
  UsageCost,
  UsageDailyPoint,
  UsageOverview,
  UsagePeriod,
  UsageScope,
  UsageSourceStatus,
  UsageTokenTotals,
} from './usage-model.js';

const PERIOD_DAYS: Record<UsagePeriod, number> = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
};

export function usageLookbackDays(period: UsagePeriod): number {
  return PERIOD_DAYS[period];
}

export function emptyUsageOverview(period: UsagePeriod): UsageOverview {
  return {
    dateRangeLabel: usageDateRangeLabel(period, Math.floor(Date.now() / 1_000)),
    cost: unavailableCost(),
    tokens: emptyTokens(),
    daily: [],
    projects: [],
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
      updatedLabel: updatedLabel(report.generatedAt),
    };
  }

  const entries = selected?.daily ?? aggregateDaily(report.repositories);
  const daily = calendarDailyPoints(entries, period, report.generatedAt);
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
    sources: report.sources.map(usageSource),
    updatedLabel: updatedLabel(report.generatedAt),
  };
}

function updatedLabel(generatedAt: number): string {
  return `Updated ${new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(generatedAt * 1_000))}`;
}

function usageDateRangeLabel(period: UsagePeriod, generatedAt: number): string {
  const end = new Date(generatedAt * 1_000);
  const start = new Date(end);
  start.setDate(start.getDate() - (usageLookbackDays(period) - 1));
  const formatter = new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: start.getFullYear() === end.getFullYear() ? undefined : 'numeric',
  });
  return `${formatter.format(start)} - ${formatter.format(end)}, ${end.getFullYear()}`;
}

function emptyTokens(): UsageTokenTotals {
  return { totalTokens: 0, inputTokens: 0, outputTokens: 0 };
}

function usageTokens(summary: CodingHarnessUsageSummary): UsageTokenTotals {
  return {
    totalTokens: summary.totalTokens,
    inputTokens: summary.inputTokens,
    outputTokens: summary.outputTokens,
    ...(summary.cachedReadTokens > 0 ? { cacheReadTokens: summary.cachedReadTokens } : {}),
    ...(summary.cachedWriteTokens > 0 ? { cacheWriteTokens: summary.cachedWriteTokens } : {}),
    ...(summary.reasoningTokens > 0 ? { reasoningTokens: summary.reasoningTokens } : {}),
  };
}

function unavailableCost(): UsageCost {
  return {
    amount: null,
    currency: 'USD',
    state: 'unavailable',
    detail: 'No reliable cost data was recorded in this period.',
  };
}

function usageCost(summary: CodingHarnessUsageSummary): UsageCost {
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
    state: 'estimated',
    detail: 'Calculated by local coding-harness records. It is not reconciled provider billing.',
  };
}

function usageDailyPoint(value: CodingHarnessDailyUsage): UsageDailyPoint {
  return {
    label: formatDay(value.day),
    cost: usageCost(value.summary),
    tokens: value.summary.totalTokens,
  };
}

function aggregateDaily(repositories: readonly CodingHarnessRepositoryUsage[]): CodingHarnessDailyUsage[] {
  const days = new Map<string, CodingHarnessUsageSummary>();
  for (const repository of repositories) {
    for (const entry of repository.daily) {
      const current = days.get(entry.day);
      days.set(entry.day, current ? mergeSummary(current, entry.summary) : entry.summary);
    }
  }
  return [...days.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([day, summary]) => ({ day, summary }));
}

/**
 * Render a calendar window rather than stretching only active days across the
 * chart. Zero-usage days deliberately have no cost value: zero would claim
 * that every source was priced, while absent preserves the cost provenance.
 */
function calendarDailyPoints(
  entries: readonly CodingHarnessDailyUsage[],
  period: UsagePeriod,
  generatedAt: number,
): UsageDailyPoint[] {
  const byDay = new Map(entries.map((entry) => [entry.day, entry]));
  const end = new Date(generatedAt * 1_000);
  const points: UsageDailyPoint[] = [];
  const days = usageLookbackDays(period);
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const date = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate() - offset));
    const day = date.toISOString().slice(0, 10);
    const entry = byDay.get(day);
    points.push(entry
      ? usageDailyPoint(entry)
      : { label: formatDay(day), cost: unavailableCost(), tokens: 0 });
  }
  return points;
}

function mergeSummary(left: CodingHarnessUsageSummary, right: CodingHarnessUsageSummary): CodingHarnessUsageSummary {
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

function formatDay(day: string): string {
  // A date-only value is already the collector's calendar day.  Noon avoids a
  // timezone offset moving its display into the previous local day.
  const value = new Date(`${day}T12:00:00`);
  return Number.isNaN(value.getTime())
    ? day
    : new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(value);
}

function usageSource(source: CodingHarnessUsageSource): UsageSourceStatus {
  const scanned = source.recordsRead > 0
    ? `${source.recordsRead.toLocaleString()} numeric records from ${source.sessionsWithUsage.toLocaleString()} ${source.sessionsWithUsage === 1 ? 'session' : 'sessions'}.`
    : null;
  switch (source.status) {
    case 'available':
      return { id: source.harnessId, harness: source.displayName, state: 'complete', description: scanned ?? 'No local usage was recorded in this period.' };
    case 'partial':
    case 'limited':
      return { id: source.harnessId, harness: source.displayName, state: 'partial', description: scanned ?? 'Only part of the local history could be read.' };
    case 'absent':
      return { id: source.harnessId, harness: source.displayName, state: 'unavailable', description: 'No local history was found.' };
    case 'unavailable':
      return { id: source.harnessId, harness: source.displayName, state: 'unavailable', description: 'A reviewed local usage reader is not available yet.' };
  }
}
