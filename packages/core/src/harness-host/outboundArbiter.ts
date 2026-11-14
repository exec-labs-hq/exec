import { fstatSync } from 'node:fs';
import type { Writable } from 'node:stream';

import { MAX_FRAME_BYTES } from './codec.js';

export const MAX_ACTIVE_HARNESS_SESSIONS = 32;
export const MAX_CONTROL_FRAMES = 64;
export const RESERVED_URGENT_CONTROL_FRAMES = 8;
export const MAX_CONTROL_FRAME_BYTES = MAX_FRAME_BYTES;
const SESSION_COALESCED_KEYS = ['phase', 'commands', 'models', 'usage'] as const;
const HOST_COALESCED_KEYS = ['inventory'] as const;
export const MAX_COALESCED_KEYS_PER_SESSION = SESSION_COALESCED_KEYS.length;
export const MAX_HOST_COALESCED_KEYS = HOST_COALESCED_KEYS.length;

export type CoalescedStateKey = 'phase' | 'commands' | 'models' | 'usage' | 'inventory';
export type ControlPriority = 'ordinary' | 'urgent';
export type SequencedFrameFactory = (sequence: number) => string;

export interface WritableProtocolStream {
  readonly writable: boolean;
  write(line: string): boolean;
  once(event: 'drain' | 'error' | 'close', listener: (...args: unknown[]) => void): unknown;
  off(event: 'drain' | 'error' | 'close', listener: (...args: unknown[]) => void): unknown;
}

export type TransportStopCode =
  | 'session_quarantined'
  | 'host_closing'
  | 'transport_closed';

export class TransportClosedError extends Error {
  constructor(readonly code: TransportStopCode = 'transport_closed') {
    super(code);
    this.name = 'TransportClosedError';
  }
}

export class DurableAdmissionError extends Error {
  constructor(readonly sessionId: string) {
    super(`durable admission slot is occupied for session ${sessionId}`);
    this.name = 'DurableAdmissionError';
  }
}

export class ControlAdmissionError extends Error {
  constructor() {
    super('control response capacity is temporarily full');
    this.name = 'ControlAdmissionError';
  }
}

interface PendingFrame {
  readonly createLine: SequencedFrameFactory;
  readonly deliveryClass: 'durable' | 'coalesced' | 'transient';
  readonly scope: string | null;
  readonly resolve?: () => void;
  readonly reject?: (error: Error) => void;
}

interface PendingControl {
  readonly line: string;
  readonly priority: ControlPriority;
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
}

type SelectedFrame =
  | { kind: 'control'; pending: PendingControl }
  | { kind: 'event'; pending: PendingFrame };

/**
 * Bounded scheduler for the Harness Host's single stdout pipe.
 *
 * The OS pipe supplies byte-level ordering and backpressure. This class only
 * decides which bounded producer gets the next physical write. It does not add
 * acknowledgements, replay, or a second delivery protocol.
 */
export class HarnessOutboundArbiter {
  private readonly ordinaryControls: PendingControl[] = [];
  private readonly urgentControls: PendingControl[] = [];
  private readonly durable = new Map<string, PendingFrame>();
  private readonly durableOrder: string[] = [];
  private readonly coalesced = new Map<string, PendingFrame>();
  private readonly sequences = new Map<string | null, number>();
  private transient: PendingFrame | null = null;
  private current: SelectedFrame | null = null;
  private writing = false;
  private closed = false;
  private idleWaiters: Array<() => void> = [];

  constructor(private readonly stream: WritableProtocolStream) {}

  get pendingCoalesced(): number {
    return this.coalesced.size;
  }

  sendControl(line: string, priority: ControlPriority = 'ordinary'): Promise<void> {
    if (this.closed || !this.stream.writable) {
      return Promise.reject(new TransportClosedError());
    }
    assertBoundedLine(line, MAX_CONTROL_FRAME_BYTES, 'control');
    const admittedControls = this.ordinaryControls.length
      + this.urgentControls.length
      + (this.current?.kind === 'control' ? 1 : 0);
    const limit = priority === 'urgent'
      ? MAX_CONTROL_FRAMES
      : MAX_CONTROL_FRAMES - RESERVED_URGENT_CONTROL_FRAMES;
    if (admittedControls >= limit) {
      return Promise.reject(new ControlAdmissionError());
    }
    return new Promise<void>((resolve, reject) => {
      const queue = priority === 'urgent' ? this.urgentControls : this.ordinaryControls;
      queue.push({ line: withNewline(line), priority, resolve, reject });
      this.pump();
    });
  }

  sendDurable(sessionId: string, createLine: SequencedFrameFactory): Promise<void> {
    if (this.closed || !this.stream.writable) {
      return Promise.reject(new TransportClosedError());
    }
    if (
      this.durable.has(sessionId) ||
      (
        this.current?.kind === 'event'
        && this.current.pending.scope === sessionId
        && this.current.pending.deliveryClass === 'durable'
      )
    ) {
      return Promise.reject(new DurableAdmissionError(sessionId));
    }
    return new Promise<void>((resolve, reject) => {
      this.durable.set(sessionId, {
        scope: sessionId,
        createLine,
        deliveryClass: 'durable',
        resolve,
        reject,
      });
      this.durableOrder.push(sessionId);
      this.pump();
    });
  }

  setCoalesced(
    sessionId: string | null,
    key: CoalescedStateKey,
    createLine: SequencedFrameFactory,
  ): void {
    if (this.closed || !this.stream.writable) return;
    if (sessionId === null && key !== 'inventory') {
      throw new Error('coalesced state key requires session scope');
    }
    if (sessionId !== null && key === 'inventory') {
      throw new Error('inventory coalescing is reserved for host scope');
    }
    const mapKey = `${sessionId ?? 'host'}\u0000${key}`;
    if (!this.coalesced.has(mapKey)) {
      const prefix = `${sessionId ?? 'host'}\u0000`;
      const scopedKeys = [...this.coalesced.keys()].filter((candidate) => candidate.startsWith(prefix));
      const limit = sessionId === null
        ? MAX_HOST_COALESCED_KEYS
        : MAX_COALESCED_KEYS_PER_SESSION;
      if (scopedKeys.length >= limit) {
        throw new Error('coalesced state capacity reached');
      }
    }
    this.coalesced.set(mapKey, { scope: sessionId, createLine, deliveryClass: 'coalesced' });
    this.pump();
  }

  trySendTransient(sessionId: string | null, createLine: SequencedFrameFactory): boolean {
    if (
      this.closed ||
      !this.stream.writable ||
      this.writing ||
      this.hasPending() ||
      this.transient !== null
    ) {
      return false;
    }
    this.transient = { scope: sessionId, createLine, deliveryClass: 'transient' };
    this.pump();
    return true;
  }

  forgetSession(sessionId: string): void {
    this.sequences.delete(sessionId);
    for (const key of SESSION_COALESCED_KEYS) {
      this.coalesced.delete(`${sessionId}\u0000${key}`);
    }
    const pending = this.durable.get(sessionId);
    if (pending) {
      pending.reject?.(new TransportClosedError('session_quarantined'));
      this.durable.delete(sessionId);
    }
  }

  close(code: TransportStopCode = 'transport_closed'): void {
    if (this.closed) return;
    this.closed = true;
    const error = new TransportClosedError(code);
    for (const control of this.ordinaryControls.splice(0)) control.reject(error);
    for (const control of this.urgentControls.splice(0)) control.reject(error);
    for (const pending of this.durable.values()) pending.reject?.(error);
    this.current?.pending.reject?.(error);
    this.durable.clear();
    this.durableOrder.length = 0;
    this.coalesced.clear();
    this.transient = null;
    this.resolveIdle();
  }

  whenIdle(): Promise<void> {
    if (!this.writing && !this.hasPending() && this.transient === null) {
      return Promise.resolve();
    }
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  private pump(): void {
    if (this.writing || this.closed) return;
    const selected = this.selectNext();
    if (!selected) {
      this.resolveIdle();
      return;
    }
    this.writing = true;
    this.current = selected;
    let line: string;
    try {
      line = selected.kind === 'control'
        ? selected.pending.line
        : this.createSequencedLine(selected.pending);
    } catch (error) {
      this.writing = false;
      this.current = null;
      selected.pending.reject?.(asError(error));
      queueMicrotask(() => this.pump());
      return;
    }

    this.writePhysical(line)
      .then(() => {
        this.writing = false;
        this.current = null;
        if (!this.closed) selected.pending.resolve?.();
        this.pump();
      })
      .catch((error: unknown) => {
        this.writing = false;
        this.current = null;
        selected.pending.reject?.(asError(error));
        this.close('transport_closed');
      });
  }

  private selectNext(): SelectedFrame | null {
    const control = this.urgentControls.shift() ?? this.ordinaryControls.shift();
    if (control) return { kind: 'control', pending: control };

    while (this.durableOrder.length > 0) {
      const sessionId = this.durableOrder.shift();
      if (sessionId === undefined) break;
      const pending = this.durable.get(sessionId);
      if (!pending) continue;
      this.durable.delete(sessionId);
      return { kind: 'event', pending };
    }

    const coalesced = this.coalesced.entries().next();
    if (!coalesced.done) {
      const [key, pending] = coalesced.value;
      this.coalesced.delete(key);
      return { kind: 'event', pending };
    }

    if (this.transient) {
      const pending = this.transient;
      this.transient = null;
      return { kind: 'event', pending };
    }
    return null;
  }

  private createSequencedLine(pending: PendingFrame): string {
    const sequence = (this.sequences.get(pending.scope) ?? 0) + 1;
    const line = pending.createLine(sequence);
    assertBoundedLine(line, MAX_FRAME_BYTES, 'event');
    this.sequences.set(pending.scope, sequence);
    return withNewline(line);
  }

  private writePhysical(line: string): Promise<void> {
    if (this.closed || !this.stream.writable) {
      return Promise.reject(new TransportClosedError());
    }
    try {
      if (this.stream.write(line)) return Promise.resolve();
    } catch (error) {
      return Promise.reject(asError(error));
    }
    return new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        this.stream.off('drain', onDrain);
        this.stream.off('error', onError);
        this.stream.off('close', onClose);
      };
      const onDrain = () => {
        cleanup();
        resolve();
      };
      const onError = (error: unknown) => {
        cleanup();
        reject(asError(error));
      };
      const onClose = () => {
        cleanup();
        reject(new TransportClosedError());
      };
      this.stream.once('drain', onDrain);
      this.stream.once('error', onError);
      this.stream.once('close', onClose);
    });
  }

  private hasPending(): boolean {
    return this.ordinaryControls.length > 0
      || this.urgentControls.length > 0
      || this.durable.size > 0
      || this.coalesced.size > 0;
  }

  private resolveIdle(): void {
    if (this.writing || this.hasPending() || this.transient !== null) return;
    for (const resolve of this.idleWaiters.splice(0)) resolve();
  }
}

export function isProtocolPipe(stream: Writable): boolean {
  if (stream !== process.stdout || (stream as Writable & { isTTY?: boolean }).isTTY) return false;
  try {
    const descriptor = fstatSync(1);
    return descriptor.isFIFO() || descriptor.isSocket();
  } catch {
    return false;
  }
}

function assertBoundedLine(line: string, limit: number, label: string): void {
  const bytes = Buffer.byteLength(line, 'utf8');
  if (bytes > limit) throw new Error(`${label} frame exceeds ${limit} bytes`);
}

function withNewline(line: string): string {
  return line.endsWith('\n') ? line : `${line}\n`;
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
