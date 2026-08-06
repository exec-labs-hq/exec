/**
 * RealtimeSocket - the thin transport a realtime host talks through.
 *
 * Feature: 2026-07-27-realtime-voice-host (T7).
 *
 * A realtime host needs to send and receive JSON frames over a full-duplex
 * connection. Abstracting that behind this interface keeps the hosts free of a
 * hard `ws` dependency and, more importantly, makes them testable without a
 * network: tests inject `FakeRealtimeSocket` and drive both directions
 * deterministically.
 */

import WebSocket from 'ws';

export interface RealtimeSocket {
  send(data: string): void;
  onOpen(cb: () => void): void;
  onMessage(cb: (data: string) => void): void;
  onClose(cb: (code: number, reason: string) => void): void;
  onError(cb: (err: Error) => void): void;
  close(): void;
  /** Bytes queued but not yet flushed to the OS, for backpressure checks. */
  readonly bufferedAmount: number;
}

/** How a host opens a socket. Injected in tests, real `ws` in production. */
export type RealtimeSocketFactory = (
  url: string,
  headers: Record<string, string>,
) => RealtimeSocket;

/** The production factory, backed by `ws`. */
export const wsSocketFactory: RealtimeSocketFactory = (url, headers) => {
  const ws = new WebSocket(url, { headers });
  return {
    send: (data) => ws.send(data),
    onOpen: (cb) => ws.on('open', cb),
    onMessage: (cb) =>
      ws.on('message', (raw, isBinary) => {
        if (!isBinary) cb(raw.toString());
      }),
    onClose: (cb) => ws.on('close', (code, reason) => cb(code, reason.toString())),
    onError: (cb) => ws.on('error', (err) => cb(err instanceof Error ? err : new Error(String(err)))),
    close: () => ws.close(),
    get bufferedAmount() {
      return ws.bufferedAmount;
    },
  };
};

/**
 * A deterministic in-memory socket for tests. The test opens it, pushes server
 * frames with `emit`, and inspects everything the host sent in `sent`.
 */
export class FakeRealtimeSocket implements RealtimeSocket {
  readonly sent: string[] = [];
  bufferedAmount = 0;
  closed = false;

  private openCb?: () => void;
  private openRequested = false;
  private messageCb?: (data: string) => void;
  private closeCb?: (code: number, reason: string) => void;
  private errorCb?: (err: Error) => void;

  send(data: string): void {
    if (this.closed) throw new Error('send after close');
    this.sent.push(data);
  }
  onOpen(cb: () => void): void {
    this.openCb = cb;
    // Order-independent: if the test already asked to open (a real socket fires
    // 'open' asynchronously after the host has registered its handler), fire now.
    if (this.openRequested) cb();
  }
  onMessage(cb: (data: string) => void): void {
    this.messageCb = cb;
  }
  onClose(cb: (code: number, reason: string) => void): void {
    this.closeCb = cb;
  }
  onError(cb: (err: Error) => void): void {
    this.errorCb = cb;
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.closeCb?.(1000, 'normal');
  }

  // --- test drivers ---------------------------------------------------------

  /** Fire the open handler, as the transport does once connected. Safe to call
   * before or after the host registers its handler. */
  open(): void {
    this.openRequested = true;
    this.openCb?.();
  }
  /** Deliver one server frame (object is JSON-encoded for realism). */
  emit(frame: unknown): void {
    this.messageCb?.(typeof frame === 'string' ? frame : JSON.stringify(frame));
  }
  fail(err: Error): void {
    this.errorCb?.(err);
  }
  /** The parsed frames the host sent, for assertions. */
  sentFrames(): any[] {
    return this.sent.map((s) => JSON.parse(s));
  }
}
