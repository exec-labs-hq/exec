/**
 * When a word the voice says will be heard, from the time the service stamps on its transcript.
 *
 * Why: a lesson's drawing must appear with the words it goes with. The transcript arrives 0.2 to 1.4
 * seconds before its sound (measured; the lead grows as the voice talks on), so the arrival time of
 * the text is not when it is heard. Its `start_ms` stamps are on the service's own clock, which does
 * not line up with the sound across a silence, but within one stretch of speech the stamps move with
 * the sound (9.2 s of stamps against 9.0 s of sound, measured). So each stretch is pinned once: the
 * stamp of its first word not yet heard, against the moment its sound was first heard. Any later
 * word is heard that much after the pin. When the voice pauses, everything said until the sound
 * stopped has been heard, so text that arrived early for after the pause still pins correctly.
 *
 * Plain English: note when the voice started talking, then count forward along its own timestamps.
 */

/** Stamps kept for re-pinning after a pause. A few sentences' worth; older ones have been heard. */
const MAX_STAMPS = 256;
/** The sound is reported in 100 ms pieces: the last loud one was heard to its end. */
const PIECE_MS = 100;

export class SpeechClock {
  private stamp: number | null = null;
  private heardAt: number | null = null;
  /** Stamps of words not known to have been heard yet, oldest first. */
  private unheard: number[] = [];

  /** The voice went quiet after it was last heard at `lastHeardAt`. The next stretch is pinned afresh. */
  quiet(lastHeardAt: number | null): void {
    const heard = lastHeardAt === null ? null : this.stampAt(lastHeardAt);
    if (heard !== null) this.unheard = this.unheard.filter((stamp) => stamp > heard + PIECE_MS);
    this.stamp = null;
    this.heardAt = null;
  }

  /** Words of the voice, stamped `startMs` on the service's clock. */
  text(startMs: number): void {
    if (!Number.isFinite(startMs)) return;
    this.unheard.push(startMs);
    if (this.unheard.length > MAX_STAMPS) this.unheard.shift();
    // Sound came first this time: the first words after it pin the stretch.
    if (this.heardAt !== null) this.stamp ??= startMs;
  }

  /** The voice is being heard at `now`. The first time in a stretch pins it to its first unheard word. */
  audible(now: number): void {
    if (this.heardAt !== null) return;
    this.heardAt = now;
    this.stamp = this.unheard[0] ?? null;
  }

  /** When the word stamped `startMs` is heard, or `null` until this stretch is pinned. */
  heardTime(startMs: number): number | null {
    if (this.stamp === null || this.heardAt === null || !Number.isFinite(startMs)) return null;
    return this.heardAt + (startMs - this.stamp);
  }

  /** The stamp being heard at time `at`, or `null` when the stretch is not pinned. */
  private stampAt(at: number): number | null {
    return this.stamp === null || this.heardAt === null ? null : this.stamp + (at - this.heardAt);
  }
}
