/**
 * Stable reliability contract used at process and transport boundaries.
 *
 * Internal causes belong in local diagnostics. `message` is always safe to
 * present to a user and must never contain raw provider bodies, secrets, or
 * command lines.
 */
export const terminalStates = ['succeeded', 'failed', 'cancelled', 'timed_out'] as const;
export type TerminalState = (typeof terminalStates)[number];

export const serviceErrorCodes = [
  'cancelled',
  'timed_out',
  'idle_timed_out',
  'unavailable',
  'backpressure',
  'invalid_input',
  'permission_denied',
  'authentication_required',
  'interactive_auth_required',
  'not_found',
  'conflict',
  'resource_busy',
  'resource_limit',
  'unsupported_file',
  'file_too_large',
  'io_failed',
  'process_failed',
  'protocol_mismatch',
  'service_exited',
  'internal',
] as const;

export type ServiceErrorCode = (typeof serviceErrorCodes)[number] | (string & {});
export type SuggestedActionKind =
  | 'retry'
  | 'restart_service'
  | 'open_settings'
  | 'reveal_path'
  | 'open_external';

export interface SuggestedAction {
  kind: SuggestedActionKind;
  label: string;
}

export interface ServiceError {
  code: ServiceErrorCode;
  message: string;
  retryable: boolean;
  requestId?: string;
  operationId?: string;
  suggestedAction?: SuggestedAction;
}

const fallback: ServiceError = {
  code: 'internal',
  message: 'The request could not be completed.',
  retryable: false,
};

/** Error carrying a safe boundary payload while retaining a private cause. */
export class ReliabilityError extends Error {
  readonly serviceError: ServiceError;

  constructor(serviceError: ServiceError, options?: ErrorOptions) {
    super(serviceError.message, options);
    this.name = 'ReliabilityError';
    this.serviceError = Object.freeze({ ...serviceError });
  }
}

export function isTerminalState(value: unknown): value is TerminalState {
  return typeof value === 'string' && (terminalStates as readonly string[]).includes(value);
}

export function isServiceError(value: unknown): value is ServiceError {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<ServiceError>;
  return (
    typeof candidate.code === 'string' &&
    candidate.code.length > 0 &&
    typeof candidate.message === 'string' &&
    candidate.message.length > 0 &&
    typeof candidate.retryable === 'boolean'
  );
}

/**
 * Normalize an unknown failure without reflecting arbitrary exception text to
 * the user. Known reliability errors preserve their safe payload.
 */
export function toServiceError(value: unknown, overrides: Partial<ServiceError> = {}): ServiceError {
  const known = value instanceof ReliabilityError
    ? value.serviceError
    : isServiceError(value)
      ? value
      : fallback;
  return { ...known, ...overrides };
}
