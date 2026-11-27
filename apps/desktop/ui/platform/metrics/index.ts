import { invoke } from '@tauri-apps/api/core';

import type { CounterName, HistogramName, MetricLabels } from './catalog.generated.js';

export type { CounterName, HistogramName, MetricLabels, MetricName } from './catalog.generated.js';

interface MetricEvent {
  readonly name: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly value: number;
}

type Send = (event: MetricEvent) => void;

/**
 * Fire and forget. It deliberately bypasses `invokeFinite`: a metric must never
 * wait on, time out, or report about its own failure. The native side checks the
 * record against the catalog, so a wrong one is refused there.
 */
const sendToNative: Send = (event) => {
  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) return;
  void invoke('metric_record', { event }).catch(() => undefined);
};

let send: Send = sendToNative;

function record(event: MetricEvent): void {
  try {
    send(event);
  } catch {
    // Instrumentation must never throw into the feature it measures.
  }
}

/** The only metrics entry point for the renderer. Names and labels come from the catalog. */
export const metrics = {
  /** Adds to a counter. */
  inc<N extends CounterName>(name: N, labels: MetricLabels[N], delta = 1): void {
    record({ name, labels, value: delta });
  },
  /** Records one histogram sample. */
  observe<N extends HistogramName>(name: N, value: number, labels: MetricLabels[N]): void {
    record({ name, labels, value });
  },
};

/** Test seam: replaces the transport and returns a function that restores it. */
export function setMetricTransportForTests(replacement: Send): () => void {
  send = replacement;
  return () => {
    send = sendToNative;
  };
}
