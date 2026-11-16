/**
 * Paces one lesson: each scene's sentence is spoken, and the scene is shown when its sentence is heard.
 *
 * Why: the agent writes scenes as it thinks, and the person should hear one sentence at a time with
 * its picture arriving as it is said, never before it (no spoilers) and never over another sentence.
 * Once a sentence is being heard the next is asked for straight away, so the voice runs on without
 * a pause (waiting for each to end left about three seconds of silence). The voice is a port, so
 * every rule here tests without a microphone, a speaker or a clock.
 * How it fits: `LessonVoice` owns one per lesson and gives it the voice's narration phases;
 * `Lesson` shows the scene it reports.
 *
 * Plain English: say the sentence, show its scene while it is said, then the next one.
 */

import { MAX_LESSON_SCENES, prepareSpeechText } from '@exec-core/exec-ui';
import { deferred, type NarratedLine, type NarrationLines } from './narration-lines.js';

export interface ConductorPorts {
  /** Ask the voice to say a line word for word. What becomes of it arrives through the lines it listens to. */
  narrate(id: string, text: string): Promise<void>;
  /** Cut off speech now. Never touches the microphone. */
  interrupt(): void;
}

export interface ConductorTiming {
  /** Longest wait for a line to start being spoken before its scene is shown anyway. */
  startGuardMs: number;
  /** Extra time allowed past the estimate for a line to finish. */
  endGuardMs: number;
}

export const DEFAULT_TIMING: ConductorTiming = { startGuardMs: 12_000, endGuardMs: 15_000 };

/** Scenes spoken in one lesson. The call pill shows "step of total" and accepts at most this many. */
export const MAX_SCENES = MAX_LESSON_SCENES;
/** A conversational voice speaks about fifteen characters a second. */
const MS_PER_CHAR = 65;
const MIN_SAY_MS = 1_200;
const MAX_SAY_MS = 20_000;
/** How long a scene whose line was never spoken is left up, at the pace it would have been read. */
const estimateSayMs = (text: string): number => Math.min(MAX_SAY_MS, Math.max(MIN_SAY_MS, text.length * MS_PER_CHAR));

export interface ConductorState {
  /** The scene shown so far; -1 before the first scene is ready. */
  current: number;
  /** How many scenes are known so far. */
  total: number;
  /** Whether the current scene's sentence actually became audible. */
  audible: boolean;
  /** Narration is over for good: finished, stopped by the person, spoken over, or the call ended. */
  stopped: boolean;
}

export class LessonConductor {
  private lines: string[] = [];
  private closed = false;
  private next = 0;
  private playing = false;
  private speaking = false;
  private stopped = false;
  private cut = false;
  private ahead: { index: number; line: NarratedLine } | null = null;
  private readonly aborts = new Set<() => void>();
  private readonly waiters: Array<() => void> = [];
  private readonly listeners = new Set<() => void>();
  private state: ConductorState = { current: -1, total: 0, audible: false, stopped: false };

  constructor(
    private readonly id: string,
    private readonly ports: ConductorPorts,
    private readonly narration: Pick<NarrationLines, 'listen'>,
    private readonly timing: ConductorTiming = DEFAULT_TIMING,
  ) {}

  /** For `useSyncExternalStore`. The state object changes only when something in it does. */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  readonly getState = (): ConductorState => this.state;

  /**
   * The sentences of the scenes written so far, in order, and whether the lesson is finished. A
   * lesson only grows: a line already taken is never taken again, however the text is re-read.
   */
  update(lines: readonly string[], closed: boolean): void {
    if (this.stopped) return;
    this.lines.push(
      ...lines.slice(this.lines.length, MAX_SCENES).map((line) => prepareSpeechText(line).text),
    );
    if (closed) this.closed = true;
    if (this.lines.length !== this.state.total) this.publish({ ...this.state, total: this.lines.length });
    this.askAhead();
    void this.run();
    this.release();
  }

  /** No more scenes will come, whatever the text says (the turn is over). */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.release();
  }

  /** Nothing is being played, and nothing more will be: a result may be spoken now. */
  get idle(): boolean {
    return this.stopped || (!this.playing && this.next >= this.lines.length && this.closed);
  }

  /** The narration was ended before every scene was heard: the person stopped it or spoke over it. */
  get cutShort(): boolean {
    return this.cut;
  }

  /** Number of active wait guards; zero once every guard has settled or timed out. */
  get pendingAbortCount(): number {
    return this.aborts.size;
  }

  /** Resolves when the lesson is idle. */
  settled(): Promise<void> {
    if (this.idle) return Promise.resolve();
    const { promise, resolve } = Promise.withResolvers<void>();
    this.waiters.push(resolve);
    return promise;
  }

  /**
   * End the narration. When the person stopped it the voice is cut off too; when they spoke over it
   * the voice has already stopped, and their own turn must be left alone.
   */
  stop(cutVoice = true): void {
    if (this.stopped) return;
    this.stopped = true;
    this.cut = true;
    this.ahead?.line.dispose();
    this.ahead = null;
    if (cutVoice) this.ports.interrupt();
    [...this.aborts].forEach((abort) => abort());
    this.publish({ ...this.state, audible: false, stopped: true });
    this.release();
  }

  private publish(state: ConductorState): void {
    this.state = state;
    this.listeners.forEach((listener) => listener());
  }

  private release(): void {
    if (!this.idle) return;
    this.stopped = true;
    this.waiters.splice(0).forEach((resolve) => resolve());
    if (!this.state.stopped) this.publish({ ...this.state, audible: false, stopped: true });
    else this.listeners.forEach((listener) => listener());
  }

  private async run(): Promise<void> {
    if (this.playing || this.stopped) return;
    this.playing = true;
    try {
      while (!this.stopped && this.next < this.lines.length) await this.play(this.next++);
    } finally {
      this.playing = false;
    }
    this.release();
  }

  private async play(index: number): Promise<void> {
    const text = this.lines[index]!;
    if (text === '') {
      this.publish({ ...this.state, current: index, audible: false });
      await this.within(deferred<never>().promise, estimateSayMs(text));
      return;
    }
    const line = this.ahead?.index === index ? this.ahead.line : this.ask(index);
    if (this.ahead?.index === index) this.ahead = null;
    try {
      const started = await this.within(line.started, this.timing.startGuardMs);
      if (this.stopped) return;
      const isAudible = started === true;
      this.publish({ ...this.state, current: index, audible: isAudible });
      this.speaking = isAudible;
      this.askAhead();
      const sayMs = estimateSayMs(text);
      const outcome = await this.within(line.ended, sayMs + this.timing.endGuardMs);
      this.speaking = false;
      if (outcome === 'interrupted') this.stop(false);
      else if (outcome === 'skipped') {
        if (this.state.audible) this.publish({ ...this.state, audible: false });
        // A voice that would not say it still leaves the scene up long enough to be read.
        await this.within(deferred<never>().promise, sayMs);
      }
    } finally {
      this.speaking = false;
      line.dispose();
    }
  }

  private ask(index: number): NarratedLine {
    const line = this.narration.listen(`${this.id}:${index}`);
    void this.ports.narrate(line.id, this.lines[index]!).catch(() => line.fail());
    return line;
  }

  /** While a line is being heard, ask for the next so it follows with no pause. Only one ahead. */
  private askAhead(): void {
    if (!this.speaking || this.ahead !== null || this.stopped || this.next >= this.lines.length || this.lines[this.next] === '') return;
    this.ahead = { index: this.next, line: this.ask(this.next) };
  }

  /** `promise`'s value, or `'timeout'` after `ms`, or `'stopped'` the moment the lesson is stopped. */
  private within<T>(promise: Promise<T>, ms: number): Promise<T | 'timeout' | 'stopped'> {
    const { promise: out, resolve } = Promise.withResolvers<T | 'timeout' | 'stopped'>();
    let settled = false;
    const abort = (): void => finish('stopped');
    const finish = (value: T | 'timeout' | 'stopped'): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      this.aborts.delete(abort);
      resolve(value);
    };
    const timer = setTimeout(() => finish('timeout'), ms);
    void promise.then(finish);
    this.aborts.add(abort);
    return out;
  }
}
