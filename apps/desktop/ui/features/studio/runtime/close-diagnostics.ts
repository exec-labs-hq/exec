/**
 * Closing a canvas reports one failure to the person as fixed copy, so the failing step would otherwise be
 * invisible. This logs the step and the native error code only: never a path, title or message text.
 */
export function reportCloseFailure(step: string, reason?: unknown): void {
  const code = (reason as { code?: unknown } | null)?.code;
  console.error('[canvas-close]', { step, code: typeof code === 'string' ? code : (reason instanceof Error ? reason.name : undefined) });
}
