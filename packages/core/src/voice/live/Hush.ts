/**
 * Silences the voice until quiet, or until the next turn for a cancelled lesson, with a hard cap.
 *
 * Why: the service has no "stop talking" message. When the person stops a lesson from a button, the
 * service goes on sending the sentence it is saying, and the line queued behind it. Dropping that
 * audio until the voice goes quiet by itself ends it cleanly, without taking the person's turn.
 *
 * Plain English: "shh" until the voice is done, then listen again.
 */

/** A silenced voice that never goes quiet is heard again after this, so the call cannot stay mute. */
export const MAX_HUSH_MS = 30_000;

export class Hush {
  private quiet: ReturnType<typeof setTimeout> | null = null;
  private cap: ReturnType<typeof setTimeout> | null = null;
  private untilTurn = false;

  constructor(private readonly onOver: () => void, private readonly quietMs: () => number, private readonly maxMs = MAX_HUSH_MS) {}

  get active(): boolean { return this.cap !== null; }
  get waitingForTurn(): boolean { return this.active && this.untilTurn; }

  /** Start or extend suppression. A cancelled lesson survives quiet gaps until a new turn or the cap. */
  extend(untilTurn = false): void {
    if (this.quiet) clearTimeout(this.quiet);
    this.quiet = null;
    this.untilTurn ||= untilTurn;
    this.cap ??= setTimeout(() => this.over(), this.maxMs);
    // Queued lesson audio can resume after a long service pause. Only a new turn or the cap
    // releases that cancellation; ordinary interruptions may still reopen after quiet.
    if (!this.untilTurn) this.quiet = setTimeout(() => this.over(), this.quietMs());
  }

  /** Over without being heard out: the person took their turn, or the call ended. */
  clear(): void {
    if (this.quiet) clearTimeout(this.quiet);
    if (this.cap) clearTimeout(this.cap);
    this.quiet = null;
    this.cap = null;
    this.untilTurn = false;
  }

  private over(): void {
    this.clear();
    this.onOver();
  }
}
