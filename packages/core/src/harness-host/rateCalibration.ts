import type { HarnessRateTraceRecord } from './rateTrace.js';

const TRACE_KEYS = [
  'deliveryClass',
  'encodedBytes',
  'harnessId',
  'monotonicUs',
  'schemaVersion',
  'semanticEventKind',
] as const;

const FAMILY_BY_HARNESS: Readonly<Record<string, string>> = {
  codex: 'Codex',
  claude_code: 'Claude',
  pi: 'Pi',
  kimi_code: 'ACP',
  grok_build: 'ACP',
  copilot: 'ACP',
  github_copilot: 'ACP',
  antigravity_cli: 'ACP',
  cursor: 'ACP',
  muse_code: 'ACP',
  hermes: 'ACP',
  omp: 'ACP',
  opencode: 'OpenCode',
};

export interface RateSummary {
  traceSeconds: number;
  durableRateP50: number;
  durableRateP95: number;
  oneSecondBurstP99: number;
  encodedBytesP99: number;
  toolLifecycleMutations: number;
}

export interface CalibrationReport {
  harnesses: Record<string, RateSummary>;
  families: Record<string, RateSummary>;
  designRate: number;
  designBurst: number;
  requiredTransactionsPerSecond: number;
  transactionDurationGateMs: number;
}

export function parseRateTraceLine(line: string): HarnessRateTraceRecord {
  const value: unknown = JSON.parse(line);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('trace row must be an object');
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  if (keys.length !== TRACE_KEYS.length || keys.some((key, index) => key !== TRACE_KEYS[index])) {
    throw new Error('trace row contains an unknown or missing field');
  }
  if (record.schemaVersion !== 1) throw new Error('unsupported trace schema');
  if (typeof record.harnessId !== 'string' || !(record.harnessId in FAMILY_BY_HARNESS)) throw new Error('unknown harness');
  if (!['durable', 'coalesced', 'transient'].includes(String(record.deliveryClass))) throw new Error('invalid delivery class');
  if (typeof record.semanticEventKind !== 'string' || record.semanticEventKind.length > 128) throw new Error('invalid event kind');
  if (!Number.isSafeInteger(record.encodedBytes) || Number(record.encodedBytes) <= 0) throw new Error('invalid encoded size');
  if (!Number.isSafeInteger(record.monotonicUs) || Number(record.monotonicUs) < 0) throw new Error('invalid timestamp');
  return record as unknown as HarnessRateTraceRecord;
}

export function calibrateRateTraces(traces: readonly HarnessRateTraceRecord[][]): CalibrationReport {
  const byHarness = new Map<string, HarnessRateTraceRecord[][]>();
  for (const trace of traces) {
    for (const harnessId of new Set(trace.map((record) => record.harnessId))) {
      const records = trace.filter((record) => record.harnessId === harnessId);
      byHarness.set(harnessId, [...(byHarness.get(harnessId) ?? []), records]);
    }
  }
  const harnesses = Object.fromEntries(
    [...byHarness].map(([harnessId, runs]) => [harnessId, summarizeRuns(runs)]),
  );
  const families: Record<string, RateSummary> = {};
  for (const [harnessId, summary] of Object.entries(harnesses)) {
    const family = FAMILY_BY_HARNESS[harnessId]!;
    const current = families[family];
    families[family] = current ? {
      traceSeconds: current.traceSeconds + summary.traceSeconds,
      durableRateP50: Math.max(current.durableRateP50, summary.durableRateP50),
      durableRateP95: Math.max(current.durableRateP95, summary.durableRateP95),
      oneSecondBurstP99: Math.max(current.oneSecondBurstP99, summary.oneSecondBurstP99),
      encodedBytesP99: Math.max(current.encodedBytesP99, summary.encodedBytesP99),
      toolLifecycleMutations: current.toolLifecycleMutations + summary.toolLifecycleMutations,
    } : summary;
  }
  const designRate = Math.max(4, ...Object.values(families).map((summary) => summary.durableRateP95));
  const designBurst = Math.max(12, ...Object.values(families).map((summary) => summary.oneSecondBurstP99));
  const requiredTransactionsPerSecond = Math.max(2 * 8 * designRate, 8 * designBurst);
  return {
    harnesses,
    families,
    designRate,
    designBurst,
    requiredTransactionsPerSecond,
    transactionDurationGateMs: Math.min(5, 1_000 / requiredTransactionsPerSecond),
  };
}

function summarizeRuns(runs: readonly HarnessRateTraceRecord[][]): RateSummary {
  const rates: number[] = [];
  const sizes: number[] = [];
  let traceSeconds = 0;
  let toolLifecycleMutations = 0;
  for (const run of runs) {
    if (run.length === 0) continue;
    let first = Number.MAX_SAFE_INTEGER;
    let last = 0;
    for (const record of run) {
      first = Math.min(first, record.monotonicUs);
      last = Math.max(last, record.monotonicUs);
    }
    const seconds = Math.max(1, Math.ceil((last - first + 1) / 1_000_000));
    traceSeconds += seconds;
    const buckets = Array<number>(seconds).fill(0);
    for (const record of run) {
      if (record.deliveryClass !== 'durable') continue;
      buckets[Math.min(seconds - 1, Math.floor((record.monotonicUs - first) / 1_000_000))]! += 1;
      sizes.push(record.encodedBytes);
      if (record.semanticEventKind === 'activity') toolLifecycleMutations += 1;
    }
    rates.push(...buckets);
  }
  return {
    traceSeconds,
    durableRateP50: percentile(rates, 50),
    durableRateP95: percentile(rates, 95),
    oneSecondBurstP99: percentile(rates, 99),
    encodedBytesP99: percentile(sizes, 99),
    toolLifecycleMutations,
  };
}

function percentile(values: readonly number[], percentileValue: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.max(0, Math.ceil(percentileValue / 100 * sorted.length) - 1)]!;
}
