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

export const isOperationActive = (operation: OperationSnapshot | null): boolean =>
  operation !== null && ['starting', 'running', 'cancelling'].includes(operation.state);

export const errorMessage = (
  reason: unknown,
  fallback = 'The request could not be completed.',
): string => {
  if (reason instanceof Error && reason.message) return reason.message;
  if (typeof reason === 'object' && reason !== null) {
    const value = reason as Partial<ServiceError>;
    if (typeof value.message === 'string' && value.message) return value.message;
  }
  if (typeof reason === 'string' && reason) return reason;
  return fallback;
};

export const operationErrorMessage = (reason: unknown): string => {
  return errorMessage(reason, 'The operation could not be started.');
};
