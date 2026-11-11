/**
 * Plays a lesson: each step is spoken, and when its sentence becomes audible its marks are drawn.
 *
 * Why: the agent sends steps as it thinks; the person should hear one sentence at a time, with the
 * drawing arriving as it is said, and nothing talking over anything else. This is the one place
 * that order is decided. The voice, the windows and the shell are ports, so every rule here tests
 * without a screen, a microphone or a clock.
 * How it fits: `useLessonPlayer` connects the ports to the app. Steps and the end arrive from the
 * agent's tools; the Console calls `begin` when it hands a spoken request to a conversation and
 * `finish` when that turn is over.
 *
 * Plain English: say the sentence, draw while it is said, then the next one.
 */

import type { LessonEndEvent, LessonStepEvent, PresentRequest } from '../../../platform/tauri/teach.js';
import type { NarrationPhase } from '../../../platform/tauri/event-contract.js';
import { estimateSayMs } from '../model/estimate.js';

export interface PlayerPorts {
  /** Ask the voice to say a line. Its progress arrives through `onNarration`. */
  narrate(id: string, text: string): Promise<void>;
  /** Cut off any ongoing speech when a lesson is stopped. */
  interrupt?(): void;
  onNarration(handler: (id: string, phase: NarrationPhase) => void): () => void;
  present(request: PresentRequest): Promise<boolean>;
  fade(): Promise<void>;
  /** Allow the agent in this conversation to teach, or a lesson under this key owned by a conversation. */
  grant(conversationId: string, ownerConversationId?: string | null): Promise<void>;
  /** The person stopped the lesson. */
  stopped(conversationId: string): Promise<void>;
  /** The request is over: take the permission back. */
  revoke(conversationId: string): Promise<void>;
  now(): number;
}

export interface PlayerTiming {
  /** Longest wait for a line to start being spoken before it is shown anyway. */
  startGuardMs: number;
  /** Extra time allowed past the estimate for a line to finish. */
  endGuardMs: number;
  /** How long the finished lesson stays up before it fades. */
  holdMs: number;
}

export const DEFAULT_TIMING: PlayerTiming = { startGuardMs: 12_000, endGuardMs: 15_000, holdMs: 2_500 };

/** What the pill needs to know. */
export interface LessonProgress {
  step: number;
  total: number;
}

interface Session {
  conversationId: string;
  lessonId: string | null;
  title: string | null;
  queue: LessonStepEvent[];
  total: number;
  /** The agent said the lesson is complete, or the turn is over. */
  closed: boolean;
  playing: boolean;
  stopped: boolean;
  finished: boolean;
  waiters: Array<() => void>;
  /** Wakes every wait in progress when the lesson is stopped. */
  aborts: Array<() => void>;
}

export class LessonPlayer {
  private session: Session | null = null;
  private lines = new Set<(id: string, phase: NarrationPhase) => void>();
  /** The grant being given right now. Whatever ends or replaces it first takes the grant back. */
  private granting: { id: string; cancelled: 'ended' | 'replaced' | null } | null = null;

  constructor(
    private readonly ports: PlayerPorts,
    private readonly onProgress: (progress: LessonProgress | null) => void,
    private readonly timing: PlayerTiming = DEFAULT_TIMING,
  ) {}

  /**
   * Start listening to the voice. Returns the way to stop. Kept apart from construction so a
   * component that is set up, torn down and set up again (as React does while developing) keeps
   * one player and whatever lesson it was given, and only ever listens once at a time.
   */
  connect(): () => void {
    return this.ports.onNarration((id, phase) => this.lines.forEach((line) => line(id, phase)));
  }

  /** A spoken request was handed to `conversationId`: its agent may now teach. */
  async begin(conversationId: string, ownerConversationId?: string | null): Promise<void> {
    if (this.granting) this.granting.cancelled = 'replaced';
    const granting: NonNullable<typeof this.granting> = { id: conversationId, cancelled: null };
    this.granting = granting;
    try {
      // Replacing a lesson ends exactly the old one, including its grant; the new one is untouched.
      if (this.session) await this.end(this.session);
      await this.ports.grant(conversationId, ownerConversationId);
    } finally {
      if (this.granting === granting) this.granting = null;
    }
    if (granting.cancelled === 'ended' || (granting.cancelled === 'replaced' && this.granting?.id !== conversationId)) {
      await this.ports.revoke(conversationId).catch(() => undefined);
      return;
    }
    if (granting.cancelled === 'replaced') return;
    this.session = {
      conversationId, lessonId: null, title: null, queue: [], total: 0,
      closed: false, playing: false, stopped: false, finished: false, waiters: [], aborts: [],
    };
  }

  /** The agent added a step. Steps for a conversation that is not being taught are ignored. */
  step(event: LessonStepEvent): void {
    const session = this.session;
    if (!session || session.conversationId !== event.conversationId || session.stopped || session.finished) return;
    if (session.lessonId !== null && session.lessonId !== event.lessonId) return;
    session.lessonId = event.lessonId;
    session.title ??= event.title;
    session.total = Math.max(session.total, event.index + 1);
    session.queue.push(event);
    void this.drain(session);
  }

  /** The agent said the lesson is complete. */
  lessonEnded(event: LessonEndEvent): void {
    const session = this.session;
    if (!session || session.conversationId !== event.conversationId || session.lessonId !== event.lessonId) return;
    session.closed = true;
    void this.drain(session);
  }

  /** The turn for `conversationId` is over. No more steps will come, so the lesson can wind up. */
  async finish(conversationId: string): Promise<void> {
    if (this.granting?.id === conversationId) this.granting.cancelled = 'ended';
    const session = this.session;
    if (!session || session.conversationId !== conversationId) return;
    session.closed = true;
    try {
      await this.drain(session);
      await this.settled(conversationId);
    } finally {
      if (this.session === session) this.session = null;
      await this.ports.revoke(conversationId).catch(() => undefined);
    }
  }

  /** The screen or the call is gone: stop whatever is playing and take every permission back. */
  async dispose(): Promise<void> {
    if (this.granting) this.granting.cancelled = 'ended';
    await this.end(this.session);
  }

  /**
   * Cut exactly the lesson under `key` short, whatever it is doing: speech stops now and its grant
   * is taken back, including one still being given. A lesson under any other key is left alone.
   */
  async abort(key: string): Promise<void> {
    if (this.granting?.id === key) this.granting.cancelled = 'ended';
    const session = this.session;
    if (session?.conversationId === key) await this.end(session);
  }

  private async end(session: Session | null): Promise<void> {
    await this.stop();
    if (!session) return;
    if (this.session === session) this.session = null;
    this.release(session);
    await this.ports.revoke(session.conversationId).catch(() => undefined);
  }

  /** Resolves when nothing is being taught or spoken for `conversationId`, so a result can be said. */
  settled(conversationId: string): Promise<void> {
    const session = this.session;
    if (!session || session.conversationId !== conversationId || this.isIdle(session)) return Promise.resolve();
    return new Promise((resolve) => session.waiters.push(resolve));
  }

  /** The person stopped it: stop speaking, fade the marks, and tell the agent. */
  async stop(): Promise<void> {
    const session = this.session;
    if (!session || session.stopped) return;
    session.stopped = true;
    session.queue = [];
    this.ports.interrupt?.();
    for (const abort of session.aborts.splice(0)) abort();
    this.release(session);
    this.onProgress(null);
    await Promise.allSettled([this.ports.stopped(session.conversationId), this.ports.fade()]);
  }

  get active(): boolean {
    return this.session !== null && !this.session.stopped && !this.session.finished && this.session.lessonId !== null;
  }

  // --- playback -------------------------------------------------------------------

  private isIdle(session: Session): boolean {
    if (session.stopped || session.finished) return true;
    return !session.playing && session.queue.length === 0 && (session.lessonId === null || session.closed);
  }

  private release(session: Session): void {
    for (const resolve of session.waiters.splice(0)) resolve();
  }

  private async drain(session: Session): Promise<void> {
    if (session.playing || session.stopped) return;
    session.playing = true;
    try {
      for (let next = session.queue.shift(); next && !session.stopped; next = session.queue.shift()) {
        await this.play(session, next);
      }
    } finally {
      session.playing = false;
    }
    if (session.stopped || session.finished) return;
    if (session.queue.length > 0) {
      void this.drain(session);
      return;
    }
    if (session.closed && session.lessonId !== null) await this.wind(session);
    else if (session.closed) this.release(session);
  }

  /** The lesson is over: let it be seen, then fade it, and only then let a result be spoken. */
  private async wind(session: Session): Promise<void> {
    await this.within(session, deferred<never>().promise, this.timing.holdMs);
    if (session.stopped) return;
    session.finished = true;
    this.onProgress(null);
    await this.ports.fade().catch(() => undefined);
    this.release(session);
  }

  private async play(session: Session, event: LessonStepEvent): Promise<void> {
    const id = `${event.lessonId}:${event.index}`;
    const started = deferred<void>();
    const ended = deferred<NarrationPhase>();
    const listener = (lineId: string, next: NarrationPhase): void => {
      if (lineId !== id) return;
      started.resolve();
      if (next !== 'started') ended.resolve(next);
    };
    this.lines.add(listener);
    try {
      const total = Math.max(session.total, event.index + 1);
      this.onProgress({ step: event.index + 1, total });
      await this.ports.narrate(id, event.step.say).catch(() => {
        started.resolve();
        ended.resolve('skipped');
      });
      await this.within(session, started.promise, this.timing.startGuardMs);
      if (session.stopped) return;
      const sayMs = estimateSayMs(event.step.say);
      // A line that never became audible is still shown, as a caption, at the pace it would be said.
      await this.ports.present({
        conversationId: session.conversationId,
        lessonId: event.lessonId,
        index: event.index,
        total,
        title: session.title,
        startedAt: this.ports.now(),
        sayMs,
      }).catch(() => false);
      const outcome = await this.within(session, ended.promise, sayMs + this.timing.endGuardMs);
      if (outcome === 'skipped') await this.within(session, deferred<never>().promise, sayMs);
      else if (outcome === 'interrupted') await this.stop();
    } finally {
      this.lines.delete(listener);
    }
  }

  /** `promise`'s value, or `'timeout'` after `ms`, or `'stopped'` the moment the person stops the lesson. */
  private within<T>(session: Session, promise: Promise<T>, ms: number): Promise<T | 'timeout' | 'stopped'> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve('timeout'), ms);
      const settle = (value: T | 'stopped'): void => {
        clearTimeout(timer);
        resolve(value);
      };
      void promise.then(settle);
      session.aborts.push(() => settle('stopped'));
    });
  }
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
