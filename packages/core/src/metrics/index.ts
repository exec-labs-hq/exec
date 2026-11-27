import { Aggregator } from './aggregator.js';
import type { CounterName, HistogramName, MetricLabels } from './catalog.generated.js';
import { chunk, collectionAllowed, defaultMetricsDirectory, writeSpoolFile } from './spool.js';

export { defaultMetricsDirectory } from './spool.js';
export type { CounterName, HistogramName, MetricLabels, MetricName } from './catalog.generated.js';

/** Records are gathered this long before they are handed to the desktop. */
const FLUSH_DELAY_MS = 30_000;
/** How long a read of the person's usage-data choice is trusted. */
const CONSENT_RECHECK_MS = 5_000;
/** Monotonic across the whole process so two instances in one PID never collide on `${service}-${pid}-${sequence}.json`. */
let sequence = 0;

export interface Metrics {
  /** Adds to a counter. Labels must match the catalog exactly. */
  inc<N extends CounterName>(name: N, labels: MetricLabels[N], delta?: number): void;
  /** Records one histogram sample. */
  observe<N extends HistogramName>(name: N, value: number, labels: MetricLabels[N]): void;
  /** Writes what is held now. Call it on the shutdown path. */
  flush(): void;
}

export interface MetricsOptions {
  /** Short stable process name, such as `harness-host`. */
  readonly service: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly directory?: string;
  readonly flushDelayMs?: number;
  readonly pid?: number;
}

/**
 * The only metrics entry point for Node processes. Recording updates an
 * in-memory aggregate and never blocks. The first record after a flush
 * schedules one write, so an idle process holds no timer; the desktop reads
 * the written file and uploads it. When usage data is off, nothing is kept.
 */
export function createMetrics(options: MetricsOptions): Metrics {
  const env = options.env ?? process.env;
  const directory = options.directory ?? defaultMetricsDirectory(env);
  const aggregator = new Aggregator();
  const pid = options.pid ?? process.pid;
  let timer: NodeJS.Timeout | undefined;

  const flush = (): void => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    const samples = aggregator.drain();
    if (samples.length === 0 || !directory) return;
    // Re-checked on the way out: the person may have opted out since the record.
    if (!collectionAllowed(directory, env)) return;
    for (const part of chunk(samples)) {
      sequence += 1;
      try {
        writeSpoolFile(directory, `${options.service}-${pid}-${sequence}`, part);
      } catch {
        // A full or unwritable disk drops this interval. Metrics never break the host.
      }
    }
  };

  const schedule = (): void => {
    if (timer || !directory) return;
    timer = setTimeout(flush, options.flushDelayMs ?? FLUSH_DELAY_MS);
    // An idle metrics timer must never keep the process alive.
    timer.unref();
  };

  // The choice lives in a file, so it is re-read now and then rather than on every record.
  let checkedAt = Number.NEGATIVE_INFINITY;
  let allowed = false;
  const enabled = (): boolean => {
    if (!directory) return false;
    const now = Date.now();
    if (now - checkedAt >= CONSENT_RECHECK_MS) {
      allowed = collectionAllowed(directory, env);
      checkedAt = now;
    }
    return allowed;
  };

  return {
    inc: (name, labels, delta = 1) => {
      if (enabled() && aggregator.add(name, delta, labels)) schedule();
    },
    observe: (name, value, labels) => {
      if (enabled() && aggregator.observe(name, value, labels)) schedule();
    },
    flush,
  };
}

let current: Metrics | undefined;

/** Builds the process metrics. Call once at the top of a process entrypoint. */
export function createProcessMetrics(service: string): Metrics {
  current = createMetrics({ service });
  return metrics;
}

/** The process metrics. Before `createProcessMetrics` it records nothing. */
export const metrics: Metrics = {
  inc: (name, labels, delta) => current?.inc(name, labels, delta),
  observe: (name, value, labels) => current?.observe(name, value, labels),
  flush: () => current?.flush(),
};
