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
  CodingHarnessUsageSummary,
  IntegrationCoverage,
} from '../../shared/ipc.js';
import { coverageCopy } from '../agent-observability/coverage-copy.js';
import type {
  UsageCost,
  UsageDailyPoint,
  UsageHarnessDailyContribution,
  UsageHarnessSummary,
  UsageOverview,
  UsagePeriod,
  UsageScope,
  UsageSourceStatus,
  UsageTokenTotals,
} from './usage-model.js';

const PERIOD_DAYS: Record<UsagePeriod, number> = {
  today: 1,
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
  const harnessDailyMap = collectHarnessDaily(targetRepositories);
  const daily = calendarDailyPoints(entries, harnessDailyMap, period, report.generatedAt);
  const totalTokens = (selected?.summary ?? report.summary).totalTokens;
  const harnesses = aggregateHarnessSummaries(
    targetRepositories,
    totalTokens,
  );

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
    harnesses,
    models,
    sources: report.coverage.map(usageCoverage),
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
  if (period === 'today') {
    const formatter = new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
    return `Today · ${formatter.format(end)}`;
  }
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
    state: 'reported',
    detail: 'Reported by this coding agent. It is not reconciled provider billing.',
  };
}

function usageDailyPoint(
  value: CodingHarnessDailyUsage,
  harnesses: readonly UsageHarnessDailyContribution[],
): UsageDailyPoint {
  return {
    day: value.day,
    label: formatDay(value.day),
    cost: usageCost(value.summary),
    tokens: value.summary.totalTokens,
    harnesses,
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

function collectHarnessDaily(
  repositories: readonly CodingHarnessRepositoryUsage[],
): Map<string, Map<string, { displayName: string; summary: CodingHarnessUsageSummary }>> {
  const dayMap = new Map<string, Map<string, { displayName: string; summary: CodingHarnessUsageSummary }>>();
  for (const repository of repositories) {
    for (const harness of repository.byHarness) {
      for (const entry of harness.daily) {
        let harnessesForDay = dayMap.get(entry.day);
        if (!harnessesForDay) {
          harnessesForDay = new Map();
          dayMap.set(entry.day, harnessesForDay);
        }
        const current = harnessesForDay.get(harness.harnessId);
        if (current) {
          current.summary = mergeSummary(current.summary, entry.summary);
        } else {
          harnessesForDay.set(harness.harnessId, {
            displayName: harness.displayName,
            summary: entry.summary,
          });
        }
      }
    }
  }
  return dayMap;
}

function aggregateHarnessSummaries(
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
      const sharePercentage = totalTokens > 0
        ? Math.min(100, Math.round((tokens.totalTokens / totalTokens) * 100))
        : 0;
      return {
        id: harnessId,
        name: item.displayName,
        sessionsWithUsage: item.sessionsWithUsage,
        cost: usageCost(item.summary),
        tokens,
        sharePercentage,
      };
    })
    .sort((a, b) => b.tokens.totalTokens - a.tokens.totalTokens);
}

/**
 * Render a calendar window rather than stretching only active days across the
 * chart. Zero-usage days deliberately have no cost value: zero would claim
 * that every source was priced, while absent preserves the cost provenance.
 */
function calendarDailyPoints(
  entries: readonly CodingHarnessDailyUsage[],
  harnessDailyMap: Map<string, Map<string, { displayName: string; summary: CodingHarnessUsageSummary }>>,
  period: UsagePeriod,
  generatedAt: number,
): UsageDailyPoint[] {
  const byDay = new Map(entries.map((entry) => [entry.day, entry]));
  const end = new Date(generatedAt * 1_000);
  const points: UsageDailyPoint[] = [];
  const days = usageLookbackDays(period);
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const date = new Date(end.getFullYear(), end.getMonth(), end.getDate() - offset);
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const dayNum = String(date.getDate()).padStart(2, '0');
    const day = `${year}-${month}-${dayNum}`;
    const entry = byDay.get(day);
    const dayHarnessMap = harnessDailyMap.get(day);
    const harnesses: UsageHarnessDailyContribution[] = [];
    if (dayHarnessMap) {
      for (const [harnessId, item] of dayHarnessMap.entries()) {
        harnesses.push({
          harnessId,
          displayName: item.displayName,
          tokens: item.summary.totalTokens,
          cost: usageCost(item.summary),
        });
      }
      harnesses.sort((a, b) => b.tokens - a.tokens);
    }
    points.push(entry
      ? usageDailyPoint(entry, harnesses)
      : { day, label: formatDay(day), cost: unavailableCost(), tokens: 0, harnesses });
  }
  return points;
}

export interface HarnessColorTokens {
  bg: string;
  text: string;
  border: string;
  dot: string;
  badge: string;
}

export function harnessColorTokens(harnessId: string): HarnessColorTokens {
  switch (harnessId.toLowerCase()) {
    case 'claude_code':
    case 'claude':
      return {
        bg: 'bg-chart-claude',
        text: 'text-chart-claude',
        border: 'border-chart-claude',
        dot: 'bg-chart-claude',
        badge: 'bg-chart-claude/10 text-chart-claude border-chart-claude/20',
      };
    case 'codex':
      return {
        bg: 'bg-chart-codex',
        text: 'text-chart-codex',
        border: 'border-chart-codex',
        dot: 'bg-chart-codex',
        badge: 'bg-chart-codex/10 text-chart-codex border-chart-codex/20',
      };
    case 'pi':
      return {
        bg: 'bg-chart-pi',
        text: 'text-chart-pi',
        border: 'border-chart-pi',
        dot: 'bg-chart-pi',
        badge: 'bg-chart-pi/10 text-chart-pi border-chart-pi/20',
      };
    case 'opencode':
      return {
        bg: 'bg-chart-opencode',
        text: 'text-chart-opencode',
        border: 'border-chart-opencode',
        dot: 'bg-chart-opencode',
        badge: 'bg-chart-opencode/10 text-chart-opencode border-chart-opencode/20',
      };
    case 'acp':
      return {
        bg: 'bg-chart-acp',
        text: 'text-chart-acp',
        border: 'border-chart-acp',
        dot: 'bg-chart-acp',
        badge: 'bg-chart-acp/10 text-chart-acp border-chart-acp/20',
      };
    default:
      return {
        bg: 'bg-chart-fallback',
        text: 'text-chart-fallback',
        border: 'border-chart-fallback',
        dot: 'bg-chart-fallback',
        badge: 'bg-chart-fallback/10 text-chart-fallback border-chart-fallback/20',
      };
  }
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

function usageCoverage(coverage: IntegrationCoverage): UsageSourceStatus {
  const state = coverage.state === 'ready'
    ? 'complete'
    : coverage.state === 'partial' || coverage.state === 'limited' || coverage.state === 'timed_out'
      ? 'partial'
      : 'unavailable';
  return {
    id: coverage.integrationId,
    harness: coverage.displayName,
    state,
    description: coverageCopy(coverage.state, 'usage'),
  };
}
