/**
 * What became of each lesson line asked for, by id: when it became audible and how it ended.
 *
 * Why: the next line is asked for while the current one is still being said, so its phases can
 * arrive before the player gets to it. Each line is listened for from the moment it is asked for,
 * so nothing it reports is missed.
 */

import type { NarrationPhase } from '../../../platform/tauri/event-contract.js';

export interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
}

export function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

export interface NarratedLine {
  readonly id: string;
  /** Settles at the line's first phase: true when it became audible, false when it never will. */
  readonly started: Promise<boolean>;
  readonly ended: Promise<NarrationPhase>;
  /** Stop listening. Safe to repeat. */
  dispose(): void;
}

export class NarrationLines {
  private readonly listeners = new Set<(id: string, phase: NarrationPhase) => void>();

  /** Every phase the voice reports, for whichever line is listening for it. */
  hear(id: string, phase: NarrationPhase): void {
    this.listeners.forEach((listener) => listener(id, phase));
  }

  /** Listen for line `id`. A line that is never said is ended with `fail`. */
  listen(id: string): NarratedLine & { fail(): void } {
    const started = deferred<boolean>();
    const ended = deferred<NarrationPhase>();
    const listener = (lineId: string, phase: NarrationPhase): void => {
      if (lineId !== id) return;
      started.resolve(phase === 'started');
      if (phase !== 'started') ended.resolve(phase);
    };
    this.listeners.add(listener);
    return {
      id,
      started: started.promise,
      ended: ended.promise,
      dispose: () => { this.listeners.delete(listener); },
      fail: () => { started.resolve(false); ended.resolve('skipped'); },
    };
  }
}
