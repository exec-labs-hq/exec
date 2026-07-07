/**
 * NarrationSubscriber — the narration layer as a first-class EventBus
 * subscriber (impl guide §2, §9; build order step 4).
 *
 * Attaches once to a bus. Per turn it spins up a fresh NarrationEngine, feeds
 * it canonical events, and streams spoken-thought turns out through
 * `onNarration` as they're produced. Faithfulness is enforced inside the
 * engine (a line claims completion only when a confirmed tool_result backs it).
 *
 * `whenIdle()` lets a caller wait until the current turn's narration has fully
 * drained — the join point a sequential runner needs before closing a trace.
 *
 * An optional `shouldEmit` predicate (epoch check, supplied by VoxSession) is
 * threaded into each engine so steps from an aborted turn are dropped before
 * they cost a narration LLM call.
 */

import type { CanonicalEvent } from './events.js';
import type { VoxConfig } from '../config.js';
import { makeNarrator, type NarrationEngine } from './narration.js';
import type { NarrationTurn } from './traceLogger.js';
import type { EventBus } from '../kernel/EventBus.js';

class Deferred<T> {
  promise: Promise<T>;
  resolve!: (v: T) => void;
  constructor() {
    this.promise = new Promise((res) => (this.resolve = res));
  }
}

export type OnNarration = (nt: NarrationTurn) => void | Promise<void>;

/** Stale-step predicate: given a step's epoch (undefined when its events carry
 * none), return false to drop the step before any narration LLM call. */
export type ShouldEmit = (epoch: number | undefined) => boolean;

export class NarrationSubscriber {
  private narrator: NarrationEngine | null = null;
  private draining: Deferred<void> | null = null;
  private unsubscribe: (() => void) | null = null;

  constructor(
    private bus: EventBus,
    private config: VoxConfig,
    private onNarration: OnNarration,
    // optional so replay/demo paths (no epochs, no barge-in) stay unchanged
    private shouldEmit?: ShouldEmit,
  ) {}

  attach(): this {
    this.unsubscribe = this.bus.subscribe((ev) => this.onEvent(ev));
    return this;
  }

  detach(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  /** Resolves when the in-flight turn's narration has finished draining. */
  whenIdle(): Promise<void> {
    return this.draining ? this.draining.promise : Promise.resolve();
  }

  private onEvent(ev: CanonicalEvent): void {
    if (ev.type === 'turn_start') {
      this.begin();
      return;
    }
    if (!this.narrator) return; // events before turn_start: ignore
    this.narrator.push(ev);
    if (ev.type === 'turn_end') this.narrator.flush();
  }

  private begin(): void {
    const provider =
      this.config.narrator === 'template' ? 'template' : this.config.narrationProvider;
    const narrator = makeNarrator(provider, this.config.verbosity, this.config.narrationModel);
    // Each turn gets a fresh engine, so the stale-epoch gate is re-wired here.
    narrator.shouldEmit = this.shouldEmit;
    narrator.start();
    this.narrator = narrator;
    const done = new Deferred<void>();
    this.draining = done;
    void this.drain(narrator, done);
  }

  private async drain(narrator: NarrationEngine, done: Deferred<void>): Promise<void> {
    const it = narrator.spokenTurns();
    for (;;) {
      const r = await it.next();
      if (r.done) break;
      await this.onNarration(r.value as NarrationTurn);
    }
    if (this.narrator === narrator) this.narrator = null;
    done.resolve();
  }
}
