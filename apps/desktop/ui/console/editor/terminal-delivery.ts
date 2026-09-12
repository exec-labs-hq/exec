/**
 * When a Terminal agent can be typed into, and when a typed prompt landed.
 *
 * A prompt aimed at a Terminal agent is delivered the way a person delivers
 * one: typed into the input box the program is showing, then submitted with
 * Enter. That only works while the program is actually reading the keyboard, so
 * the decisions about *when* live here, apart from the session lifecycle, and
 * are pure so they can be tested without a PTY.
 *
 * The rule that matters most is the one about silence. A program that has
 * printed nothing has not drawn an input box either, so typing into it puts
 * the prompt nowhere: the bytes are consumed by a terminal no program is
 * reading yet, and nothing fails. Cold starts - a fresh worktree, an agent
 * being launched for the first time - are exactly where that happens, so
 * silence is a reason to keep waiting, never a reason to type.
 */

/**
 * How long a prompt waits for its terminal to come up.
 *
 * Sending and opening are one interaction: a person can choose a Terminal agent
 * and press Enter before its process has finished starting. Bounded, because a
 * prompt must reach an outcome - delivered, or explained - and never sit.
 */
export const PROMPT_START_TIMEOUT_MS = 15_000;

/**
 * How long the program's output must be quiet before it is typed into.
 *
 * A full-screen agent spawns, then paints a banner and an input box, and only
 * then reads a keystroke. Typing during that paint is dropped, which loses the
 * prompt without failing anything. Output arriving and then stopping is the
 * evidence that the paint is done.
 */
export const PROMPT_PAINT_QUIET_MS = 250;

/**
 * The longest a prompt waits for that quiet, measured from the program's first
 * output.
 *
 * Quiet is evidence, not a requirement. An agent that animates a spinner never
 * goes quiet, and waiting for silence that will not come would hold a prompt
 * for as long as the process lives. A program that has been drawing for this
 * long has an input box, so typing is safe and waiting longer is not better.
 */
export const PROMPT_PAINT_BUDGET_MS = 2_500;

/**
 * The longest a prompt waits for a program that has printed nothing at all.
 *
 * Long, because this is a cold start: resolving a launch environment, loading a
 * Node CLI, and reaching a first paint can take many seconds on a slow disk.
 * Bounded, because a prompt that can never be delivered has to say so.
 */
export const PROMPT_SILENT_CEILING_MS = 20_000;

/** Polling interval while waiting. Short; every wait here is bounded. */
export const PROMPT_POLL_MS = 50;

/**
 * How long the program has to answer the keystrokes it was sent.
 *
 * Every agent we launch echoes what is typed into its input box, so new output
 * after a write is the evidence that the write was read. Without it, Enter
 * would be pressed into a program that never saw the prompt - and in the worst
 * case would answer some first-run question with it.
 */
export const PROMPT_ECHO_TIMEOUT_MS = 2_000;

/**
 * Gap between the typed prompt and the Enter that submits it.
 *
 * The programs we launch redraw on input. Submitting in the same read as the
 * last characters can be taken as part of them, which again loses the prompt
 * silently.
 */
export const PROMPT_SUBMIT_DELAY_MS = 80;

/** `wait` means poll again; the other two are terminal answers. */
export type InputReadiness = 'wait' | 'ready' | 'silent';

/**
 * Whether the program can be typed into yet.
 *
 * @param bytes Total bytes the program has produced on this wire.
 * @param firstOutputAt When the first of those bytes arrived, or null for none.
 * @param lastOutputAt When the last of them arrived.
 * @param startedAt When this wait began.
 */
export function inputReadiness({
  bytes,
  firstOutputAt,
  lastOutputAt,
  startedAt,
  now,
}: {
  bytes: number;
  firstOutputAt: number | null;
  lastOutputAt: number;
  startedAt: number;
  now: number;
}): InputReadiness {
  if (bytes <= 0 || firstOutputAt === null) {
    return now - startedAt >= PROMPT_SILENT_CEILING_MS ? 'silent' : 'wait';
  }
  if (now - lastOutputAt >= PROMPT_PAINT_QUIET_MS) return 'ready';
  return now - firstOutputAt >= PROMPT_PAINT_BUDGET_MS ? 'ready' : 'wait';
}
