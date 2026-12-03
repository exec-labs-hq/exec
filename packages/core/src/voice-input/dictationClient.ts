/**
 * The desktop side of the dictation relay socket.
 *
 * Why: opening a transcription connection costs up to a second, which would be felt on the first
 * word. So one socket is kept warm between takes and closed only after a minute of disuse, and a
 * take started while it is still connecting has its frames held and sent in order once it opens.
 * How it fits: `DictationController` starts, feeds and ends takes here; this class owns only the
 * transport (connect, frame, reconnect, the take-id match). It never touches the microphone.
 */

import { randomUUID } from 'node:crypto';
import { processLogger } from '../logging/index.js';
import { metrics } from '../metrics/index.js';
import type { RealtimeSocket, RealtimeSocketFactory } from '../voice/realtime/socket.js';
import type { DictationFailure } from './dictationProtocol.js';

/** A warm socket is closed after this long with no take. */
export const IDLE_CLOSE_MS = 60_000;
/**
 * Backstop only. The relay answers every take itself within its dial (8s) and final (2s) limits;
 * this fires if the relay is silent past both.
 */
export const FINAL_BACKSTOP_MS = 12_000;
/** Frames held while connecting: 100ms each, so this is longer than the longest take. */
const MAX_HELD_FRAMES = 1_600;

/** The relay URL. `http` becomes `ws`; a language is sent only when the person chose one. */
export function dictationUrl(apiBaseUrl: string, language: string | undefined): string {
  const base = `${apiBaseUrl.replace(/\/$/, '').replace(/^http/, 'ws')}/v1/dictation/live`;
  return language === undefined ? base : `${base}?language=${encodeURIComponent(language)}`;
}

export interface TakeHandlers {
  onFinal(text: string): void;
  onFailed(reason: DictationFailure): void;
}

export interface DictationClientDeps {
  /** The relay URL for a language (`undefined` detects it). */
  url(language: string | undefined): string;
  /** A current bearer token. Rejects when signed out. */
  authorization(): Promise<string>;
  socketFactory: RealtimeSocketFactory;
  idleCloseMs?: number;
  finalBackstopMs?: number;
}

type Take = { id: string; handlers: TakeHandlers; backstop: ReturnType<typeof setTimeout> | null };

export class DictationClient {
  private socket: RealtimeSocket | null = null;
  private open = false;
  private language: string | undefined;
  private held: string[] = [];
  private take: Take | null = null;
  private idle: ReturnType<typeof setTimeout> | null = null;
  /** Bumped on every (re)connect so a late callback from a replaced socket is ignored. */
  private generation = 0;

  constructor(private readonly deps: DictationClientDeps) {}

  /** Start connecting now, so the next take finds a ready socket. Safe to call repeatedly. */
  warm(language: string | undefined): void {
    if (this.socket !== null && this.language !== language) this.closeSocket();
    this.language = language;
    this.armIdle();
    if (this.socket === null) void this.connect();
  }

  startTake(_id: string, language: string | undefined, handlers: TakeHandlers): void {
    this.cancelTake();
    const id = randomUUID();
    this.take = { id, handlers, backstop: null };
    this.warm(language);
    this.post({ type: 'take.start', take: id });
  }

  /** One chunk of 24 kHz mono 16-bit speech. */
  audio(pcm: Buffer): void {
    if (this.take === null) return;
    this.post({ type: 'take.audio', data: pcm.toString('base64') });
  }

  endTake(): void {
    const take = this.take;
    if (take === null) return;
    this.post({ type: 'take.end' });
    take.backstop = setTimeout(() => this.fail(take, 'timeout'), this.deps.finalBackstopMs ?? FINAL_BACKSTOP_MS);
    take.backstop.unref?.();
  }

  cancelTake(): void {
    if (this.take === null) return;
    if (this.open) this.post({ type: 'take.cancel' });
    this.abandonTake();
    this.closeSocket();
  }

  close(): void {
    this.abandonTake();
    this.closeSocket();
  }

  private async connect(): Promise<void> {
    const generation = ++this.generation;
    let token: string;
    try {
      token = await this.deps.authorization();
    } catch {
      if (generation === this.generation) this.lost('auth');
      return;
    }
    if (generation !== this.generation) return;
    let socket: RealtimeSocket;
    try {
      socket = this.deps.socketFactory(this.deps.url(this.language), { Authorization: `Bearer ${token}` });
    } catch {
      this.lost('offline');
      return;
    }
    this.socket = socket;
    socket.onOpen(() => {
      if (generation !== this.generation) return;
      this.open = true;
      for (const frame of this.held.splice(0)) socket.send(frame);
    });
    socket.onMessage((data) => { if (generation === this.generation) this.receive(data); });
    socket.onError((error) => { if (generation === this.generation) this.lost(error.message.includes('401') ? 'auth' : 'offline'); });
    socket.onClose(() => { if (generation === this.generation) this.lost(this.open ? 'upstream' : 'offline'); });
  }

  private post(frame: Record<string, string>): void {
    const text = JSON.stringify(frame);
    if (this.open && this.socket !== null) {
      this.socket.send(text);
      return;
    }
    if (this.held.length >= MAX_HELD_FRAMES) {
      const take = this.take;
      if (take !== null) this.fail(take, 'upstream');
      return;
    }
    this.held.push(text);
  }

  private receive(data: string): void {
    let frame: { type?: unknown; take?: unknown; text?: unknown; code?: unknown };
    try {
      frame = JSON.parse(data) as typeof frame;
    } catch {
      return;
    }
    const take = this.take;
    // An answer to a take the desktop already gave up on must never be taken for the current one.
    if (take === null || (frame.take !== undefined && frame.take !== take.id)) return;
    if (frame.type === 'take.final' && typeof frame.text === 'string') {
      this.abandonTake();
      take.handlers.onFinal(frame.text);
    } else if (frame.type === 'error') {
      this.fail(take, frame.code === 'timeout' ? 'timeout' : 'upstream');
    }
  }

  /** The socket is gone: the take in flight fails, and the next take reconnects. */
  private lost(reason: DictationFailure): void {
    this.closeSocket();
    const take = this.take;
    if (take !== null) this.fail(take, reason);
  }

  private fail(take: Take, reason: DictationFailure): void {
    if (this.take !== take) return;
    this.abandonTake();
    this.closeSocket();
    processLogger().child({ component: 'dictation' }).warn('dictation attempt failed', { code: reason });
    metrics.inc('exec_voice_failures_total', { reason: reason === 'upstream' || reason === 'mic' ? 'other' : reason });
    take.handlers.onFailed(reason);
  }

  private abandonTake(): void {
    if (this.take?.backstop) clearTimeout(this.take.backstop);
    this.take = null;
    // The warm minute counts from the last take, not from the first frame of a long one.
    if (this.socket !== null) this.armIdle();
  }

  private closeSocket(): void {
    this.generation += 1;
    const socket = this.socket;
    this.socket = null;
    this.open = false;
    this.held = [];
    if (this.idle !== null) clearTimeout(this.idle);
    this.idle = null;
    try { socket?.close(); } catch { /* already closed */ }
  }

  private armIdle(): void {
    if (this.idle !== null) clearTimeout(this.idle);
    this.idle = setTimeout(() => {
      this.idle = null;
      if (this.take === null) this.closeSocket();
      else this.armIdle();
    }, this.deps.idleCloseMs ?? IDLE_CLOSE_MS);
    this.idle.unref?.();
  }
}
