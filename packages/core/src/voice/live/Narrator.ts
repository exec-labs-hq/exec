/**
 * Speaks a lesson's lines, and reports when each one is heard and when it is over.
 *
 * Why: a lesson draws while Exec speaks, so a step's drawing must start when its own words are heard,
 * not when the line was requested, and not when the voice starts a preamble ("Sure, let me show
 * you") before it. The voice's transcript tells which words belong to which line (`LineAligner`), and
 * `SpeechClock` turns the stamp on those words into the moment they are heard. A line is first asked
 * for only while the voice is quiet, so an earlier reply is never taken for it. Asking for each line
 * only after the last went quiet left about three seconds of silence between sentences (measured on
 * the real service), so while a line is being heard the next one is asked for at once: the service
 * queues it and runs straight on. A pause before the next line's words are heard is the service
 * catching up, not the end of a line (a 1.7 s stall mid-line was measured). The voice going quiet
 * ends the last line, and a line whose words are never recognised starts shortly after its sound
 * does, so nothing can hang.
 * How it fits: `LiveVoiceInput` owns one, feeds it the voice's loudness changes, its transcript and
 * barge-ins, and gives it a way to ask the service to say something.
 *
 * Plain English: "say this" (and "then this"), "it started", "it finished" - or "it never happened".
 */

import { LineAligner } from './LineAligner.js';
import { SpeechClock } from './SpeechClock.js';

export type NarrationPhase = 'started' | 'ended' | 'interrupted' | 'skipped';

export interface NarratorDeps {
  /**
   * Ask the service to say `text`. Returns false when there is no call to say it on. `refused` is
   * called later if the service had no room for it, so the line is not waited for in vain.
   */
  ask(text: string, refused: () => void): boolean;
  onPhase(id: string, phase: NarrationPhase): void;
  isSpeaking(): boolean;
  /** How long to wait for a line to become audible before giving up on it. */
  startWaitMs?: number;
  /** How long to wait for the voice to be quiet before asking at all. */
  quietWaitMs?: number;
}

const START_WAIT_MS = 8_000;
const QUIET_WAIT_MS = 10_000;
/** A line whose words are never recognised starts this long after its sound does. */
const WORDS_WAIT_MS = 2_500;
/** No line waits longer than this for its words to be heard, whatever the stamps say. */
const MAX_CUE_MS = 5_000;
/** A line never takes longer than this per character, plus a margin, so a stuck voice cannot hold a lesson. */
const MAX_MS_PER_CHAR = 150;
const MAX_MARGIN_MS = 15_000;

type Stage = 'quiet' | 'asked' | 'speaking';

interface Line {
  id: string;
  text: string;
  stage: Stage;
  timer: ReturnType<typeof setTimeout> | null;
  /** The service's stamp on the first of its words that was recognised. */
  startMs: number | null;
}

export class Narrator {
  private line: Line | null = null;
  /** Asked for while `line` is being said, so it follows with no pause. At most one. */
  private next: Line | null = null;
  private readonly aligner = new LineAligner();
  private readonly clock = new SpeechClock();
  /** The current line starting, or the next one taking over, at the moment its words are heard. */
  private cue: ReturnType<typeof setTimeout> | null = null;
  /** The voice paused while a line was heard and before the next one's words were: it will go on. */
  private paused = false;
  /** When the voice was last heard, so a pause knows how far it got. */
  private lastHeardAt: number | null = null;

  constructor(private readonly deps: NarratorDeps) {}

  /**
   * Say `text`. While the current line is being said this one is queued right behind it; otherwise
   * a line still in flight is dropped (reported `skipped`): the lesson moved on.
   */
  say(id: string, text: string): void {
    if (this.line?.stage === 'speaking' && this.next === null && this.cue === null) {
      const next: Line = { id, text, stage: 'asked', timer: null, startMs: null };
      if (!this.deps.ask(text, () => this.refused(next))) {
        this.deps.onPhase(id, 'skipped');
        return;
      }
      this.next = next;
      this.aligner.queue(text);
      return;
    }
    this.finish('skipped');
    this.line = { id, text, stage: 'quiet', timer: null, startMs: null };
    if (!this.deps.isSpeaking()) {
      this.ask();
      return;
    }
    this.arm(this.deps.quietWaitMs ?? QUIET_WAIT_MS, () => {
      if (this.deps.isSpeaking()) this.finish('skipped');
      else this.ask();
    });
  }

  /** The voice is being heard. Called for every loud moment. */
  voiceStarted(): void {
    this.lastHeardAt = Date.now();
    this.clock.audible(this.lastHeardAt);
    const line = this.line;
    if (line?.stage === 'speaking' && this.paused && this.cue === null) {
      // The sound is back after a pause. The next line takes over when its words are heard, or, if
      // they are never recognised, shortly after.
      const at = this.next?.startMs == null ? null : this.clock.heardTime(this.next.startMs);
      this.setCue(at === null ? WORDS_WAIT_MS : at - this.lastHeardAt, () => this.handOver());
    }
    if (line?.stage !== 'asked' || this.cue !== null) return;
    if (line.startMs !== null) this.startAt(line, line.startMs);
    else this.setCue(WORDS_WAIT_MS, () => this.speak(line));
  }

  /** The voice went quiet: the line is over, and a queued one is waiting to be heard. */
  voiceStopped(): void {
    this.clock.quiet(this.lastHeardAt);
    const line = this.line;
    if (line?.stage === 'speaking' && this.next !== null) {
      // A takeover timed by the stretch before the pause no longer holds: it is timed again when the sound returns.
      this.clearCue();
      this.paused = true;
    } else if (line?.stage === 'speaking') {
      this.finish('ended');
      this.promote(true);
    } else if (line?.stage === 'asked' && this.cue !== null) {
      // A cue belongs to audible output. Wait finitely for sound to return before timing it again.
      this.clearCue();
      this.arm(this.deps.startWaitMs ?? START_WAIT_MS, () => this.finish('skipped'));
    } else if (line?.stage === 'quiet') {
      this.clear();
      this.ask();
    }
  }

  /** Words the voice said, stamped `startMs` by the service. They tell which line it is on. */
  heard(text: string, startMs: number): void {
    this.clock.text(startMs);
    const line = this.line;
    // Followed from the moment the line is asked for: its text runs ahead of its sound.
    if (line === null || line.stage === 'quiet') return;
    const begun = this.aligner.begun;
    const moved = this.aligner.hear(text);
    if (line.stage === 'asked') {
      if (begun || !this.aligner.begun) return;
      line.startMs = startMs;
      this.clearCue();
      this.startAt(line, startMs);
    } else if (moved && this.next !== null && (this.cue === null || this.paused)) {
      this.next.startMs = startMs;
      // Unpinned only while paused before the sound resumes: the words are heard as soon as it does.
      const heardAt = this.clock.heardTime(startMs);
      if (heardAt === null) this.clearCue();
      else this.setCue(heardAt - Date.now(), () => this.handOver());
    }
  }

  /** The queued line takes over: its words are being heard. The aligner already follows it. */
  private handOver(): void {
    this.finish('ended');
    this.promote(false);
    if (this.line) this.speak(this.line);
  }

  /**
   * The service had no room for `line`, so no words are coming for it. A lesson line is optional
   * speech: its step is drawn without it, now rather than after the wait for audio that cannot arrive.
   */
  private refused(line: Line): void {
    if (this.next === line) this.dropNext();
    else if (this.line === line && line.stage === 'asked') this.finish('skipped');
  }

  /** The person finished speaking: a line that waited for the floor may be asked for now. */
  floorReleased(): void {
    if (this.line?.stage !== 'quiet' || this.deps.isSpeaking()) return;
    this.clear();
    this.ask();
  }

  /** The person spoke over the voice. */
  interrupted(): void {
    this.dropNext();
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

  /** Cancel the lesson; report whether the service was already asked for speech that may still arrive. */
  cancel(): boolean {
    const requested = (this.line !== null && this.line.stage !== 'quiet') || this.next !== null;
    this.dropNext();
    this.finish('skipped');
    return requested;
  }

  /** Start `line` when its first words are heard, once the clock knows when that is. */
  private startAt(line: Line, startMs: number): void {
    const heardAt = this.clock.heardTime(startMs);
    if (heardAt !== null) this.setCue(heardAt - Date.now(), () => this.speak(line));
  }

  private speak(line: Line): void {
    this.clearCue();
    line.stage = 'speaking';
    this.arm(line.text.length * MAX_MS_PER_CHAR + MAX_MARGIN_MS, () => {
      this.finish('ended');
      this.promote(true);
    });
    this.deps.onPhase(line.id, 'started');
  }

  /** The queued line becomes the one waiting to be heard. Its words are followed from now unless they already are. */
  private promote(follow: boolean): void {
    this.clearCue();
    this.paused = false;
    const next = this.next;
    this.next = null;
    if (!next) return;
    this.line = next;
    if (follow) this.aligner.follow(next.text, null);
    this.arm(this.deps.startWaitMs ?? START_WAIT_MS, () => this.finish('skipped'));
  }

  private dropNext(): void {
    this.clearCue();
    this.paused = false;
    const next = this.next;
    this.next = null;
    if (next) {
      this.aligner.queue(null);
      this.deps.onPhase(next.id, 'skipped');
    }
  }

  private ask(): void {
    const line = this.line;
    if (!line) return;
    this.clear();
    if (!this.deps.ask(line.text, () => this.refused(line))) {
      this.finish('skipped');
      return;
    }
    line.stage = 'asked';
    // Its words arrive as text before they are audible, so they are followed from the moment it is asked for.
    this.aligner.follow(line.text, null);
    this.arm(this.deps.startWaitMs ?? START_WAIT_MS, () => this.finish('skipped'));
  }

  private setCue(ms: number, fn: () => void): void {
    this.clearCue();
    // A line about to start no longer waits to become audible: its own cue is the bound now.
    if (this.line?.stage === 'asked') this.clear();
    if (ms <= 0) {
      fn();
      return;
    }
    this.cue = setTimeout(() => {
      this.cue = null;
      fn();
    }, Math.min(MAX_CUE_MS, Math.max(0, ms)));
  }

  private clearCue(): void {
    if (this.cue) clearTimeout(this.cue);
    this.cue = null;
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
    this.clearCue();
    this.line = null;
    // Interrupting a line that was never audible is the same as it not happening.
    this.deps.onPhase(line.id, line.stage === 'speaking' || phase !== 'interrupted' ? phase : 'skipped');
  }
}
