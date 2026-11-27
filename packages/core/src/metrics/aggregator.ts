import { METRIC_DEFINITIONS, type MetricDefinition } from './catalog.generated.js';

/** One metric delta in the wire format shared with Rust and the API. */
export interface WireSample {
  readonly n: string;
  readonly l?: Readonly<Record<string, string>>;
  readonly v?: number;
  readonly b?: readonly number[];
  readonly s?: number;
}

/** The API refuses counts above this per sample, so aggregates saturate here. */
const MAX_COUNT = 1_000_000;
const MAX_SUM = 1e12;

const DEFINITIONS = new Map<string, MetricDefinition>(METRIC_DEFINITIONS.map((d) => [d.name, d]));

interface Series {
  readonly definition: MetricDefinition;
  readonly labels: Record<string, string>;
  value: number;
  readonly buckets: number[];
  sum: number;
}

/**
 * Aggregates deltas in memory until they are drained. A record that breaks the
 * catalog is refused and counted, never stored, so a wrong call site cannot
 * create a series or put a free-form value on the wire.
 */
export class Aggregator {
  private readonly series = new Map<string, Series>();
  refused = 0;

  add(name: string, delta: number, labels: Readonly<Record<string, string>>): boolean {
    // The value is checked first: a refused record must not leave an empty series behind.
    if (!Number.isFinite(delta) || delta < 0) return this.refuse();
    if (delta === 0) return false;
    const series = this.open(name, 'counter', labels);
    if (!series) return false;
    series.value = Math.min(series.value + delta, MAX_COUNT);
    return true;
  }

  observe(name: string, value: number, labels: Readonly<Record<string, string>>): boolean {
    if (!Number.isFinite(value) || value < 0) return this.refuse();
    const series = this.open(name, 'histogram', labels);
    if (!series) return false;
    const bounds = series.definition.buckets;
    const index = bounds.findIndex((bound) => value <= bound);
    const slot = index === -1 ? bounds.length : index;
    series.buckets[slot] = Math.min((series.buckets[slot] ?? 0) + 1, MAX_COUNT);
    series.sum = Math.min(series.sum + value, MAX_SUM);
    return true;
  }

  get isEmpty(): boolean {
    return this.series.size === 0;
  }

  /** Takes everything recorded so far, leaving the aggregator empty. */
  drain(): WireSample[] {
    const samples = [...this.series.values()].map((s): WireSample => {
      const l = Object.keys(s.labels).length > 0 ? s.labels : undefined;
      return s.definition.type === 'counter'
        ? { n: s.definition.name, ...(l && { l }), v: s.value }
        : { n: s.definition.name, ...(l && { l }), b: s.buckets, s: s.sum };
    });
    this.series.clear();
    return samples;
  }

  clear(): void {
    this.series.clear();
  }

  /** Finds or creates the series, or returns undefined after counting the refusal. */
  private open(name: string, kind: 'counter' | 'histogram', labels: Readonly<Record<string, string>>): Series | undefined {
    const definition = DEFINITIONS.get(name);
    if (!definition || definition.type !== kind) return this.refuseUndefined();
    const given = Object.keys(labels);
    if (given.length !== definition.labels.length) return this.refuseUndefined();
    const values: string[] = [];
    for (const label of definition.labels) {
      const value = labels[label.name];
      if (value === undefined || !label.values.includes(value)) return this.refuseUndefined();
      values.push(value);
    }
    const key = `${name}\u00ff${values.join('\u00ff')}`;
    let series = this.series.get(key);
    if (!series) {
      series = {
        definition,
        labels: Object.fromEntries(definition.labels.map((label, i) => [label.name, values[i] as string])),
        value: 0,
        buckets: new Array<number>(definition.buckets.length + 1).fill(0),
        sum: 0,
      };
      this.series.set(key, series);
    }
    return series;
  }

  private refuse(): false {
    this.refused += 1;
    return false;
  }

  private refuseUndefined(): undefined {
    this.refused += 1;
    return undefined;
  }
}
