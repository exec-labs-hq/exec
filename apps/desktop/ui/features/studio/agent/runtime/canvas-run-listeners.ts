import { on } from '../../../../platform/tauri/events.js';
import type { EventPayloadMap } from '../../../../platform/tauri/event-contract.js';
import type { CanvasRunSignals } from '../model/run-signals.js';

export interface RunListeners {
  /** Resolves when both Studio listeners are registered; rejects (after retiring) when either fails. */
  ready: Promise<void>;
  /** Route this run's events to its signal owner. Events before this call are dropped, never queued. */
  bind: (signals: CanvasRunSignals) => void;
  /** Exact, idempotent unsubscribe, including a registration that resolves after this call. */
  retire: () => void;
}

interface Options {
  projectId: string;
  isLive: () => boolean;
  onChange: () => void;
}

/**
 * The run's two Studio signal listeners. They are registered before native create, so the run id
 * is unknown at registration; nothing is held for it. The signal owner admits only its exact run.
 */
export function registerCanvasRunListeners(options: Options): RunListeners {
  let retired = false;
  let sink: CanvasRunSignals | null = null;
  const stops: Array<() => void> = [];
  const live = (): boolean => !retired && options.isLive();
  const retain = async (subscription: Promise<() => void>): Promise<void> => {
    const stop = await subscription;
    if (retired) stop();
    else stops.push(stop);
  };
  const subscribe = <E extends 'studio://run-activity' | 'studio://generation'>(
    name: E,
    deliver: (signals: CanvasRunSignals, event: EventPayloadMap[E]) => boolean,
  ): Promise<void> => retain(new Promise<() => void>((resolve) => {
    resolve(on(name, (event) => {
      if (!live() || !sink || event?.projectId !== options.projectId) return;
      if (deliver(sink, event)) options.onChange();
    }));
  }));
  const retire = (): void => {
    retired = true;
    sink = null;
    for (const stop of stops.splice(0)) stop();
  };
  const ready = Promise.allSettled([
    subscribe('studio://run-activity', (signals, event) => signals.activity(event)),
    subscribe('studio://generation', (signals, event) => signals.generation(event)),
  ]).then((results) => {
    const failed = results.find((result) => result.status === 'rejected');
    if (failed?.status === 'rejected') {
      retire();
      throw failed.reason;
    }
  });
  return { ready, bind: (signals) => { if (!retired) sink = signals; }, retire };
}
