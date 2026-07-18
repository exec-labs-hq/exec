/**
 * TraceSubscriber — the trace logger as an EventBus subscriber (impl guide §2,
 * §9; build order step 4). Accumulates each turn's canonical events from the
 * bus; replay/eval narration turns may be fed in by replay runners. Live speech
 * lines are added by VoxSession through SpeechScheduler. `flush()` writes one
 * NarrateBench JSONL record.
 */

import type { CanonicalEvent } from './events.js';
import type { EventBus } from '../kernel/EventBus.js';
import {
  type Interrupt,
  type NarrateBenchRecord,
  type NarrationTurn,
  type Permission,
  type Timings,
  TraceLogger,
} from './traceLogger.js';

export class TraceSubscriber {
  private utterance = '';
  private unsubscribe: (() => void) | null = null;

  constructor(
    private bus: EventBus,
    private logger: TraceLogger,
  ) {}

  attach(): this {
    this.unsubscribe = this.bus.subscribe((ev) => this.onEvent(ev));
    return this;
  }

  detach(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  /** Set the utterance for the next turn (turn_start opens the record). */
  setUtterance(text: string): void {
    this.utterance = text;
  }

  addNarration(nt: NarrationTurn): void {
    this.logger.addNarration(nt);
  }

  addPermission(p: Permission): void {
    this.logger.addPermission(p);
  }

  addInterrupt(it: Interrupt): void {
    this.logger.addInterrupt(it);
  }

  setTimings(t: Timings): void {
    this.logger.setTimings(t);
  }

  /** Close the open turn and write its record. */
  flush(): NarrateBenchRecord | null {
    return this.logger.endTurn();
  }

  private onEvent(ev: CanonicalEvent): void {
    if (ev.type === 'turn_start') {
      const u = (ev.payload.utterance as string) ?? this.utterance;
      this.logger.beginTurn(ev.turnId, u);
    }
    this.logger.addEvent(ev);
  }
}
