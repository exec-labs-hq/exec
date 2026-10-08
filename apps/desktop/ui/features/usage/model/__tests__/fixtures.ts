import type { CodingHarnessUsageReport, UsageBucket } from '../contracts.js';

export function bucket(overrides: Partial<UsageBucket> & Pick<UsageBucket, 'day' | 'harnessId' | 'model'>): UsageBucket {
  return {
    tokens: { uncachedInputTokens: 10, cacheReadTokens: 60, cacheWriteTokens: 5, outputTokens: 25, reasoningTokens: 7 },
    costUsd: 1.5,
    unpricedTokens: 0,
    ...overrides,
  };
}

/** 2026-10-08 at local noon, so local-day math never straddles midnight. */
export const NOON = Math.floor(new Date(2026, 9, 8, 12).getTime() / 1000);

export function report(overrides: Partial<CodingHarnessUsageReport> = {}): CodingHarnessUsageReport {
  return {
    generatedAt: NOON,
    lookbackDays: 3,
    pricingAsOf: '2026-10-01',
    harnesses: [
      { harnessId: 'codex', displayName: 'Codex', status: 'ok' },
      { harnessId: 'pi', displayName: 'Pi', status: 'ok' },
    ],
    buckets: [],
    ...overrides,
  };
}
