/**
 * FakeHost - a deterministic RealtimeHost for tests.
 *
 * Feature: 2026-07-27-realtime-voice-host (T6).
 *
 * No network, no timers, no audio device. Tests drive it by calling
 * `emitToolCall`, `emitAudio`, and `emitTranscript`, and observe the runtime's
 * responses through `injected`, `cancelled`, and `sentAudio`. It exists so the
 * dispatch contract and floor control are testable without a provider, and so
 * the conformance suite can prove any real host honours the same seam.
 */

import type {
  InjectedItem,
  RealtimeHost,
  RealtimeHostHandlers,
  RealtimeHostState,
  RealtimeToolCall,
  RealtimeUsage,
  ToolTicket,
} from './realtimeHost.js';

export class FakeHost implements RealtimeHost {
  state: RealtimeHostState = 'idle';
  private handlers: RealtimeHostHandlers = {};

  /** Everything the runtime injected, in order, for assertions. */
  readonly injected: InjectedItem[] = [];
  /** Uplink PCM the runtime forwarded. */
  readonly sentAudio: Buffer[] = [];
  /** Count of barge-in cancels. */
  cancelCount = 0;
  /** Context primed via seed() during rollover, in order. */
  readonly seeded: string[] = [];

  async connect(handlers: RealtimeHostHandlers): Promise<void> {
    this.handlers = handlers;
    this.setState('connecting');
    this.setState('live');
  }

  sendAudio(pcm: Buffer): void {
    this.sentAudio.push(pcm);
  }

  inject(item: InjectedItem): void {
    this.injected.push(item);
  }

  seed(context: string): void {
    this.seeded.push(context);
  }

  cancelResponse(): void {
    this.cancelCount += 1;
  }

  async close(): Promise<void> {
    this.setState('closed');
  }

  // --- test drivers ---------------------------------------------------------

  /** Simulate the model calling a tool; returns the runtime's ticket. */
  async emitToolCall(call: RealtimeToolCall): Promise<ToolTicket | undefined> {
    return this.handlers.onToolCall?.(call);
  }

  /** Simulate downlink audio from the model. */
  emitAudio(pcm: Buffer): void {
    this.handlers.onAudio?.(pcm);
  }

  emitTranscript(role: 'user' | 'assistant', text: string, final = true): void {
    this.handlers.onTranscript?.(role, text, final);
  }

  emitUsage(usage: RealtimeUsage): void {
    this.handlers.onUsage?.(usage);
  }

  private setState(state: RealtimeHostState): void {
    this.state = state;
    this.handlers.onStateChange?.(state);
  }
}
