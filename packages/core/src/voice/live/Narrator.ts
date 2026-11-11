/**
 * Speaks one lesson line at a time, and reports when it is audible and when it is over.
 *
 * Why: a lesson draws while Exec speaks, so the drawing must start when the sentence can be heard,
 * not when it was requested. The voice service gives no timestamps, so this watches the audio
 * instead: the first loud chunk after the line was asked for is "audible", and the voice going
 * quiet is "over". Lines are asked for only while the voice is quiet, because loudness from an
 * earlier reply would otherwise be mistaken for this line.
 * How it fits: `LiveVoiceInput` owns one, feeds it the voice's loudness changes and barge-ins, and
 * gives it a way to ask the service to say something.
 *
 * Plain English: "say this", then "it started", then "it finished" - or "it never happened".
 */

export type NarrationPhase = 'started' | 'ended' | 'interrupted' | 'skipped';

export interface NarratorDeps {
  /** Ask the service to say `text`. Returns false when there is no call to say it on. */
  ask(text: string): boolean;
  onPhase(id: string, phase: NarrationPhase): void;
  isSpeaking(): boolean;
  /** How long to wait for a line to become audible before giving up on it. */
  startWaitMs?: number;
  /** How long to wait for the voice to be quiet before asking at all. */
  quietWaitMs?: number;
}

const START_WAIT_MS = 8_000;
const QUIET_WAIT_MS = 10_000;
/** A line never takes longer than this per character, plus a margin, so a stuck voice cannot hold a lesson. */
const MAX_MS_PER_CHAR = 150;
const MAX_MARGIN_MS = 15_000;

type Stage = 'quiet' | 'asked' | 'speaking';

interface Line {
  id: string;
  text: string;
  stage: Stage;
  timer: ReturnType<typeof setTimeout> | null;
}

export class Narrator {
  private line: Line | null = null;

  constructor(private readonly deps: NarratorDeps) {}

  /** Say `text`. A line still in flight is dropped (reported `skipped`): the lesson moved on. */
  say(id: string, text: string): void {
    this.finish('skipped');
    this.line = { id, text, stage: 'quiet', timer: null };
    if (!this.deps.isSpeaking()) {
      this.ask();
      return;
    }
    this.arm(this.deps.quietWaitMs ?? QUIET_WAIT_MS, () => {
      if (this.deps.isSpeaking()) this.finish('skipped');
      else this.ask();
    });
  }

  /** The voice became audible. */
  voiceStarted(): void {
    const line = this.line;
    if (line?.stage !== 'asked') return;
    line.stage = 'speaking';
    this.arm(line.text.length * MAX_MS_PER_CHAR + MAX_MARGIN_MS, () => this.finish('ended'));
    this.deps.onPhase(line.id, 'started');
  }

  /** The voice went quiet. */
  voiceStopped(): void {
    const line = this.line;
    if (line?.stage === 'speaking') this.finish('ended');
    else if (line?.stage === 'quiet') {
      this.clear();
      this.ask();
    }
  }

  /** The person spoke over the voice. */
  interrupted(): void {
    this.finish('interrupted');
  }

  /** The narrator as the playback sees it: loudness changes and interruptions only. */
  asLines(): { voiceStarted(): void; voiceStopped(): void; interrupted(): void } {
    return {
      voiceStarted: () => this.voiceStarted(),
      voiceStopped: () => this.voiceStopped(),
      interrupted: () => this.interrupted(),
    };
  }

  /** The call is over. Nothing more will be said. */
  cancel(): void {
    this.finish('skipped');
  }

  private ask(): void {
    const line = this.line;
    if (!line) return;
    this.clear();
    if (!this.deps.ask(line.text)) {
      this.finish('skipped');
      return;
    }
    line.stage = 'asked';
    this.arm(this.deps.startWaitMs ?? START_WAIT_MS, () => this.finish('skipped'));
  }

  private arm(ms: number, fn: () => void): void {
    this.clear();
    if (this.line) this.line.timer = setTimeout(fn, ms);
  }

  private clear(): void {
    if (this.line?.timer) clearTimeout(this.line.timer);
    if (this.line) this.line.timer = null;
  }

  /** Report how the current line ended. `ended` after `skipped` or twice is never reported. */
  private finish(phase: Exclude<NarrationPhase, 'started'>): void {
    const line = this.line;
    if (!line) return;
    this.clear();
    this.line = null;
    // Interrupting a line that was never audible is the same as it not happening.
    this.deps.onPhase(line.id, line.stage === 'speaking' || phase !== 'interrupted' ? phase : 'skipped');
  }
}
