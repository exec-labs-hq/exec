export type OperationKind =
  | 'clone_repository'
  | 'scaffold_project'
  | 'register_project'
  | 'create_worktree'
  | 'remove_worktree';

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

export const operationErrorMessage = (reason: unknown): string => {
  if (typeof reason === 'object' && reason !== null) {
    const value = reason as Partial<ServiceError>;
    if (typeof value.message === 'string' && value.message) return value.message;
  }
  return 'The operation could not be started.';
};
