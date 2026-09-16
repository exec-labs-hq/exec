import type {
  CodingHarnessUsageAccuracy,
  CodingHarnessUsageCost,
  CodingHarnessUsageReport,
  CodingHarnessUsageSummary,
} from './model/contracts.js';
import { invokeFinite } from '../../platform/tauri/client.js';
import { isBrowserPreview } from '../../platform/tauri/runtime.js';

function mockCodingHarnessUsageReport(lookbackDays: number): CodingHarnessUsageReport {
  const now = new Date();
  const day = (offset: number): string => {
    const value = new Date(now);
    value.setDate(value.getDate() - offset);
    return value.toISOString().slice(0, 10);
  };
  const cost = (costUsd: number | null, accuracy: CodingHarnessUsageAccuracy): CodingHarnessUsageCost => ({
    currency: 'USD',
    costUsd,
    accuracy,
  });
  const summary = (
    inputTokens: number,
    outputTokens: number,
    cachedReadTokens: number,
    cachedWriteTokens: number,
    reasoningTokens: number,
    costUsd: number | null,
    accuracy: CodingHarnessUsageAccuracy,
  ): CodingHarnessUsageSummary => ({
    inputTokens,
    outputTokens,
    cachedReadTokens,
    cachedWriteTokens,
    reasoningTokens,
    totalTokens: inputTokens + outputTokens,
    cost: cost(costUsd, accuracy),
  });
  const codexDaily = [
    { day: day(2), summary: summary(198_000, 30_000, 36_000, 9_800, 7_400, null, 'unavailable') },
    { day: day(0), summary: summary(52_100, 10_400, 2_300, 1_100, 1_000, null, 'unavailable') },
  ];
  const piDaily = [
    { day: day(1), summary: summary(278_000, 48_100, 55_000, 13_000, 10_500, 2.55, 'harness_reported') },
    { day: day(0), summary: summary(234_000, 36_000, 58_000, 14_900, 10_500, 2.55, 'harness_reported') },
  ];
  const execDaily = [
    ...codexDaily.slice(0, 1),
    ...piDaily.slice(0, 1),
    { day: day(0), summary: summary(286_100, 46_400, 60_300, 16_000, 11_500, 2.55, 'partial') },
  ];
  const tuneDaily = [
    { day: day(2), summary: summary(100_000, 15_000, 20_000, 5_000, 3_000, 0.8, 'harness_reported') },
    { day: day(1), summary: summary(145_000, 25_000, 32_000, 8_000, 6_000, 0.95, 'harness_reported') },
    { day: day(0), summary: summary(197_800, 31_300, 45_100, 8_200, 6_600, 1.67, 'harness_reported') },
  ];
  const tune = summary(442_800, 71_300, 97_100, 21_200, 15_600, 3.42, 'harness_reported');
  const exec = summary(762_100, 124_500, 151_300, 38_800, 29_400, 5.1, 'partial');
  const isTodayOnly = lookbackDays === 1;
  return {
    generatedAt: Math.floor(Date.now() / 1_000),
    lookbackDays,
    summary: isTodayOnly
      ? summary(483_900, 77_700, 105_400, 24_200, 18_100, 4.22, 'partial')
      : summary(1_204_900, 195_800, 248_400, 60_000, 45_000, 8.52, 'partial'),
    repositories: [
      {
        repositoryId: 'p-exec',
        repositoryName: 'exec',
        summary: exec,
        byHarness: [
          { harnessId: 'pi', displayName: 'Pi', sessionsWithUsage: 3, summary: summary(512_000, 84_100, 113_000, 27_900, 21_000, 5.10, 'harness_reported'), daily: piDaily },
          { harnessId: 'codex', displayName: 'Codex', sessionsWithUsage: 2, summary: summary(250_100, 40_400, 38_300, 10_900, 8_400, null, 'unavailable'), daily: codexDaily },
        ],
        daily: execDaily,
      },
      {
        repositoryId: 'p-tune',
        repositoryName: 'tune-rpa',
        summary: tune,
        byHarness: [{ harnessId: 'opencode', displayName: 'OpenCode', sessionsWithUsage: 2, summary: tune, daily: tuneDaily }],
        daily: tuneDaily,
      },
    ],
    models: [],
    sources: [
      { harnessId: 'codex', displayName: 'Codex', status: 'available', recordsRead: 12, sessionsWithUsage: 2 },
      { harnessId: 'opencode', displayName: 'OpenCode', status: 'available', recordsRead: 8, sessionsWithUsage: 2 },
      { harnessId: 'pi', displayName: 'Pi', status: 'available', recordsRead: 9, sessionsWithUsage: 3 },
      { harnessId: 'claude_code', displayName: 'Claude Code', status: 'partial', recordsRead: 4, sessionsWithUsage: 1 },
    ],
    coverage: [
      { integrationId: 'antigravity', displayName: 'Antigravity', state: 'unsupported_history', recordsExamined: 0, recordsAdmitted: 0, recordsOmitted: 0, stale: false },
      { integrationId: 'claude_code', displayName: 'Claude Code', state: 'partial', recordsExamined: 4, recordsAdmitted: 4, recordsOmitted: 0, stale: false },
      { integrationId: 'codex', displayName: 'Codex', state: 'ready', recordsExamined: 12, recordsAdmitted: 12, recordsOmitted: 0, stale: false },
      { integrationId: 'opencode', displayName: 'OpenCode', state: 'ready', recordsExamined: 8, recordsAdmitted: 8, recordsOmitted: 0, stale: false },
      { integrationId: 'pi', displayName: 'Pi', state: 'ready', recordsExamined: 9, recordsAdmitted: 9, recordsOmitted: 0, stale: false },
    ],
  };
}

export const getCodingHarnessUsageReport = (
  repositoryId: string | null,
  lookbackDays: number,
): Promise<CodingHarnessUsageReport> =>
  isBrowserPreview
    ? Promise.resolve(mockCodingHarnessUsageReport(lookbackDays))
    : invokeFinite<CodingHarnessUsageReport>('coding_harness_usage_report', {
      repository_id: repositoryId,
      lookback_days: lookbackDays,
    });
