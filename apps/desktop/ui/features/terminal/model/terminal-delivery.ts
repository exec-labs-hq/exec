/** Pure readiness policy for bounded typed-terminal prompt delivery. */
// Allow the same startup window as the finite native PTY creation command.
export const PROMPT_START_TIMEOUT_MS = 45_000;
export const PROMPT_PAINT_QUIET_MS = 250;
export const PROMPT_PAINT_BUDGET_MS = 2_500;
export const PROMPT_SILENT_CEILING_MS = 20_000;
export const PROMPT_POLL_MS = 50;
export const PROMPT_ECHO_TIMEOUT_MS = 2_000;
export const PROMPT_SUBMIT_DELAY_MS = 80;

export type InputReadiness = 'wait' | 'ready' | 'silent';

/** Decides whether output proves the terminal program can safely read input. */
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

/** Upper bound on how long a prefill waits for a person to answer a startup dialog. */
export const PROMPT_DIALOG_WAIT_MS = 120_000;

const STARTUP_DIALOG_PATTERNS: readonly RegExp[] = [
  /do you trust/i,
  /trust (the contents of )?this (folder|directory|workspace|project)/i,
  /(yes|no),? (i )?trust/i,
  /allow .* to (access|work in|run in)/i,
  /press enter to (continue|confirm)/i,
];

/**
 * True while the visible screen is a first-run dialog (for example a folder trust
 * question) that would swallow typed text instead of the prompt input.
 */
export function showsStartupDialog(screenText: string): boolean {
  return STARTUP_DIALOG_PATTERNS.some((pattern) => pattern.test(screenText));
}
