import type {
  CodingHarnessDailyUsage,
  CodingHarnessRepositoryUsage,
  CodingHarnessUsageSummary,
} from './contracts.js';
import { formatUsageDay, usageLookbackDays } from './dates.js';
import { mergeSummary, unavailableCost, usageCost } from './summary.js';
import type {
  UsageDailyPoint,
  UsageHarnessDailyContribution,
  UsagePeriod,
} from './view.js';

export function aggregateDaily(
  repositories: readonly CodingHarnessRepositoryUsage[],
): CodingHarnessDailyUsage[] {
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

export function collectHarnessDaily(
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

export function calendarDailyPoints(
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
      harnesses.sort((left, right) => right.tokens - left.tokens);
    }
    points.push(entry
      ? {
        day: entry.day,
        label: formatUsageDay(entry.day),
        cost: usageCost(entry.summary),
        tokens: entry.summary.totalTokens,
        harnesses,
      }
      : { day, label: formatUsageDay(day), cost: unavailableCost(), tokens: 0, harnesses });
  }
  return points;
}
