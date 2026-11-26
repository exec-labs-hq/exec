import { invoke } from '@tauri-apps/api/core';

import { toNativeEvent } from './wire.js';

export type ForwardLevel = 'warn' | 'error';

export interface ForwardedEvent {
  readonly level: ForwardLevel;
  readonly component: string;
  readonly message: string;
  /** JSON text, already redacted and bounded by the logger. */
  readonly fields?: string;
}

type Send = (event: ForwardedEvent) => void;

/**
 * Fire and forget. It deliberately bypasses `invokeFinite`: a log call must
 * never wait on, time out, or log about its own failure.
 */
const sendToNative: Send = (event) => {
  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) return;
  void invoke('ui_log', { event: toNativeEvent(event) }).catch(() => undefined);
};

let send: Send = sendToNative;

export function forwardToNative(event: ForwardedEvent): void {
  try {
    send(event);
  } catch {
    // Logging must never throw into the caller.
  }
}

/** Test seam: replaces the transport and returns a function that restores it. */
export function setLogTransportForTests(replacement: Send): () => void {
  send = replacement;
  return () => {
    send = sendToNative;
  };
}
