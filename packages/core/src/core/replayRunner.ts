/**
 * replayRunner — drive narration + trace from a canned canonical-event stream
 * (build order step 4). Same EventBus + subscribers as the live kernel path, so
 * `demo`/`replay` exercise the exact narration/trace code, no brain required.
 */

import type { CanonicalEvent } from './events.js';
import type { VoxConfig } from '../config.js';
import { EventBus } from '../kernel/EventBus.js';
import { TraceLogger, type NarrationTurn, emptyTimings } from './traceLogger.js';
import { NarrationSubscriber } from './narrationSubscriber.js';
import { TraceSubscriber } from './traceSubscriber.js';
import type { Provider } from '../providers/Provider.js';

export interface ReplayHooks {
  onNarration?: (nt: NarrationTurn) => void | Promise<void>;
  hostedNarrationProvider?: Provider;
}

/** Replay a single turn's events through the bus subscribers. */
export async function runReplay(
  config: VoxConfig,
  logger: TraceLogger,
  events: CanonicalEvent[],
  utterance: string,
  delaySec = 0,
  hooks: ReplayHooks = {},
): Promise<void> {
  const bus = new EventBus();
  const trace = new TraceSubscriber(bus, logger);
  const narration = new NarrationSubscriber(
    bus,
    config,
    async (nt) => {
      trace.addNarration(nt);
      await hooks.onNarration?.(nt);
    },
    undefined,
    hooks.hostedNarrationProvider,
  );
  trace.attach();
  narration.attach();
  trace.setUtterance(utterance);

  const t0 = performance.now();
  for (const ev of events) {
    if (delaySec) await new Promise((r) => setTimeout(r, delaySec * 1000));
    bus.emit(ev);
  }
  await narration.whenIdle();

  const timings = emptyTimings();
  timings.roundTripMs = performance.now() - t0;
  trace.setTimings(timings);
  trace.flush();

  narration.detach();
  trace.detach();
}
