/**
 * Hard limits on what the delegate model may stream or ask for in one go.
 *
 * Why: function arguments arrive piece by piece from outside, so nothing about their size, count
 * or number of steps can be trusted. Each limit is checked before the data is kept or handed on.
 * How it fits: `ToolCalls` owns one `ArgBudget` and asks it before it keeps any piece.
 *
 * Plain English: a lesson may be long, but not long enough to fill the computer's memory.
 */

/** Argument bytes one call may write. */
export const MAX_CALL_ARG_BYTES = 256 * 1024;
/** Argument bytes all calls being written may hold together. */
export const MAX_TOTAL_ARG_BYTES = 768 * 1024;
/** Calls that may be mid-write at once. */
export const MAX_OPEN_STREAMS = 16;
/** Steps one lesson may hand on. */
export const MAX_LESSON_STEPS = 40;
/** Calls one run may have answered; the rest get a short failure. */
export const MAX_BATCH_CALLS = 32;
/** Unfinished delegations retained at once, including those missing their end event. */
export const MAX_PENDING_BATCHES = 32;
/** Answers kept for one run, failures included. Anything past this is dropped. */
export const MAX_BATCH_ANSWERS = MAX_BATCH_CALLS * 2;

export class ArgBudget {
  private total = 0;

  /** Keep `bytes` more for a call that already holds `held`. False means over a limit: keep nothing. */
  reserve(held: number, bytes: number): boolean {
    if (held + bytes > MAX_CALL_ARG_BYTES || this.total + bytes > MAX_TOTAL_ARG_BYTES) return false;
    this.total += bytes;
    return true;
  }

  release(bytes: number): void {
    this.total = Math.max(0, this.total - bytes);
  }

  get held(): number {
    return this.total;
  }
}
