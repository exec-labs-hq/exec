import { createLogger } from '../../../platform/logging/index.js';

const log = createLogger('pane-fault');

/** `componentStack` is component names only: code structure, not user content. */
export function logPaneFault(scope: 'center' | 'right' | 'console', error: Error, componentStack?: string | null): void {
  log.error('pane fault', { scope, error, componentStack });
}
