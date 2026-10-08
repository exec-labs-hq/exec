/**
 * What native code reports about coding-agent usage on this machine.
 *
 * Counts are disjoint: processed tokens are uncached input + cache read +
 * cache write + output. `reasoningTokens` is a subset of `outputTokens`.
 */
export interface UsageTokens {
  uncachedInputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  reasoningTokens: number;
}

/** Everything one harness recorded for one model on one local day. */
export interface UsageBucket {
  /** Local calendar day, `YYYY-MM-DD`. */
  day: string;
  harnessId: string;
  model: string;
  tokens: UsageTokens;
  /** USD: harness-recorded where present, otherwise a list-price estimate. */
  costUsd: number;
  /** Tokens with no recorded or known price. They are not in `costUsd`. */
  unpricedTokens: number;
}

/** How completely a harness's local history was read. */
export type HarnessReadStatus = 'ok' | 'partial' | 'missing' | 'failed';

export interface HarnessUsageStatus {
  harnessId: string;
  displayName: string;
  status: HarnessReadStatus;
}

export interface CodingHarnessUsageReport {
  /** Unix seconds. */
  generatedAt: number;
  lookbackDays: number;
  /** Date of the price snapshot behind every estimated cost, `YYYY-MM-DD`. */
  pricingAsOf: string;
  harnesses: HarnessUsageStatus[];
  buckets: UsageBucket[];
}
