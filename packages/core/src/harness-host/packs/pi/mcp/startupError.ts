import { AdapterError } from '../../../adapter.js';

/** Preserve only fixed messages owned by Exec; provider errors may contain secrets. */
const KNOWN_STARTUP_ERRORS = new Set([
  'Exec tool access is invalid.',
  'Exec tool guidance is too large.',
  'The Exec tool catalog is too large.',
  'The Exec tool catalog is invalid.',
  'The Exec tool catalog has too many pages.',
  'Canvas tools are unavailable.',
  'Exec tools are unavailable for this Pi conversation.',
  'Exec tools could not start and their process did not stop.',
  'Pi did not attach the Exec tools.',
  'Pi did not attach the Exec tools in time.',
  'Pi could not register the Exec tools.',
  'Exec tools connection failed.',
  'Exec tools connection closed.',
]);

export function piMcpStartupError(error: unknown): AdapterError {
  const message = error instanceof Error && KNOWN_STARTUP_ERRORS.has(error.message)
    ? error.message : 'Exec tools could not start for this Pi conversation.';
  return new AdapterError('unsupported_capability', message, true);
}
