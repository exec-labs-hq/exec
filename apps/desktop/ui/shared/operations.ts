export type OperationKind =
  | 'clone_repository'
  | 'scaffold_repository'
  | 'register_repository'
  | 'create_worktree'
  | 'archive_worktree'
  | 'remove_worktree'
  | 'install_runtime';

export type OperationState =
  | 'starting'
  | 'running'
  | 'cancelling'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'timed_out';

export interface SuggestedAction {
  kind: 'retry' | 'restart_service' | 'open_settings' | 'reveal_path' | 'open_external';
  label: string;
}

export interface ServiceError {
  code: string;
  message: string;
  retryable: boolean;
  requestId?: string;
  operationId?: string;
  suggestedAction?: SuggestedAction;
}

export interface OperationSnapshot<T = unknown> {
  id: string;
  kind: OperationKind;
  state: OperationState;
  phase: string;
  message: string;
  startedAtMs: number;
  lastProgressAtMs: number;
  percent?: number;
  terminalError?: ServiceError;
  result?: T;
}

/**
 * The only message shown for a failed request unless a caller supplies a
 * reviewed, task-specific fallback.
 *
 * Failure details belong in diagnostic logs and support reports. Returning
 * backend text here would expose implementation details at every UI surface
 * that renders an operation or rejected command.
 */
export const GENERIC_FAILURE_MESSAGE = "Couldn't complete that action. Try again.";

export const isOperationActive = (operation: OperationSnapshot | null): boolean =>
  operation !== null && ['starting', 'running', 'cancelling'].includes(operation.state);

export const errorMessage = (
  _reason: unknown,
  fallback = GENERIC_FAILURE_MESSAGE,
): string => fallback;

export const operationErrorMessage = (reason: unknown): string => errorMessage(reason);
