/**
 * Event bus — the kernel's fan-out. Producers `emit` CanonicalEvents; trace
 * logging, UI/task projection, and replay/eval narration can subscribe.
 * Synchronous dispatch in subscription order; subscriber errors are isolated so
 * one bad listener can't stall the loop.
 */

import type { CanonicalEvent } from '../core/events.js';

export type Subscriber = (ev: CanonicalEvent) => void;

export class EventBus {
  private subscribers = new Set<Subscriber>();

  subscribe(cb: Subscriber): () => void {
    this.subscribers.add(cb);
    return () => this.subscribers.delete(cb);
  }

  emit(ev: CanonicalEvent): void {
    for (const cb of this.subscribers) {
      try {
        cb(ev);
      } catch {
        // a faulty subscriber must not break the agent loop
      }
    }
  }
}
