import { createLogger, reduceErrorValue } from './logger.js';

let installed = false;

/**
 * Records uncaught renderer errors and rejected promises once per window. Only
 * the error class and source location are logged, never the message text.
 */
export function installGlobalErrorLogging(component: string): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  const log = createLogger(component);
  window.addEventListener('error', (event) => {
    log.error('uncaught error', {
      error: event.error,
      file: event.filename?.split('/').pop(),
      line: event.lineno,
      column: event.colno,
    });
  });
  window.addEventListener('unhandledrejection', (event) => {
    log.error('unhandled rejection', { reason: reduceErrorValue(event.reason) });
  });
}

/** Test seam to reset once-per-window listener state between unit tests. */
export function resetGlobalErrorLoggingForTests(): void {
  installed = false;
}
