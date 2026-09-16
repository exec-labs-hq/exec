/** Pure readiness policy for bounded typed-terminal prompt delivery. */
export const PROMPT_START_TIMEOUT_MS = 15_000;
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
