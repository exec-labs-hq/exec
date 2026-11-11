/**
 * Decides whether a local speech detection should be treated as the person, using the service's
 * input transcript. The detector's start is only a candidate; recognised words confirm it.
 *
 * Why: the engine's voice detector also fires on music and other room sound, and flushing the reply
 * is irreversible. Text the service transcribed from the microphone is evidence that speech occurred.
 * How it fits: `LiveVoiceInput` calls `begin` on a local speech start with the end time of the last
 * user transcript the service had already sent (its own `start_ms`/`end_ms` timeline, never a local
 * counter), feeds every user transcript delta to `hear`, and calls `end` on speech end. The one
 * callback runs at most once per candidate; the owner flushes the reply there. `force` is an
 * explicit request: it confirms at once, and a later `begin` keeps it until `end` or `reset`.
 *
 * What it rules out: text inside [square] or (round) annotations such as "[music playing]", even when
 * the label is split across deltas, and transcript ranges the service had already reported when the
 * candidate began (end at or before the watermark, or starting before it). A range that starts at
 * the watermark can be a fresh continuation, so it counts. Any letter or digit outside annotations
 * confirms.
 *
 * What it does not prove: who spoke, or that the text belongs to this candidate. Two signals only,
 * the watermark and the annotations. Words of an earlier utterance that the service had not yet
 * transcribed when the candidate began (a late tail) start after the watermark and can still confirm
 * a new candidate. State is a few numbers: no timers, no buffers.
 *
 * Plain English: music may make the detector twitch; recognised new words make Exec stop talking.
 */

const OPEN = new Set(['[', '(']);
const CLOSE = new Set([']', ')']);
const WORD = /[\p{L}\p{N}]/u;

export class TranscriptInterruption {
  private active = false;
  private confirmed = false;
  /** Provider-timeline end of the last transcript known at `begin`; null when none was known. */
  private watermarkMs: number | null = null;
  /** Annotation brackets opened and not yet closed; carried across deltas, never below zero. */
  private depth = 0;

  constructor(private readonly onConfirmed: () => void) {}

  /** A local speech start. `watermarkMs` is the service's last user transcript end, or null. */
  begin(watermarkMs: number | null): void {
    if (this.confirmed) return; // An explicit or recognised floor is kept until `end` or `reset`.
    this.active = true;
    this.depth = 0;
    this.watermarkMs = watermarkMs !== null && Number.isFinite(watermarkMs) ? watermarkMs : null;
  }

  /** The person asked explicitly (a host barge-in): take the floor now. Once per candidate. */
  force(): void {
    if (this.confirmed) return;
    this.active = true;
    this.confirmed = true;
    this.onConfirmed();
  }

  /** One user transcript delta with its provider-timeline range. */
  hear(text: string, startMs: number, endMs: number): void {
    if (!this.active || this.confirmed) return;
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return;
    if (this.watermarkMs !== null && (endMs <= this.watermarkMs || startMs < this.watermarkMs)) return;
    for (const char of text) {
      if (OPEN.has(char)) this.depth += 1;
      else if (CLOSE.has(char)) this.depth = Math.max(0, this.depth - 1);
      else if (this.depth === 0 && WORD.test(char)) {
        this.confirmed = true;
        this.onConfirmed();
        return;
      }
    }
  }

  /** The detector's speech ended. Returns whether the candidate was confirmed, then clears it. */
  end(): boolean {
    const confirmed = this.confirmed;
    this.reset();
    return confirmed;
  }

  /** Forget the candidate: a late transcript can no longer confirm anything. */
  reset(): void {
    this.active = false;
    this.confirmed = false;
    this.depth = 0;
    this.watermarkMs = null;
  }
}
