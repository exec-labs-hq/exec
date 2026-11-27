import { invoke } from '@tauri-apps/api/core';
import { emit } from '@tauri-apps/api/event';
import {
  HARNESS_CLIENT_DEADLINE_MS,
  HARNESS_NATIVE_DEADLINE_MS,
} from '../../../../../packages/core/src/harness-host/deadlines.js';
import { EVENTS, type ServiceHealthPayload } from './event-contract.js';
import { createLogger } from '../logging/index.js';
import { metrics } from '../metrics/index.js';
import { GENERIC_FAILURE_MESSAGE, type ServiceError } from './operations.js';

const log = createLogger('ipc');

export const FINITE_COMMAND_TIMEOUT_MS = 45_000;

export const HARNESS_COMMAND_TIMEOUT_MS = HARNESS_CLIENT_DEADLINE_MS;

if (HARNESS_COMMAND_TIMEOUT_MS <= HARNESS_NATIVE_DEADLINE_MS) {
  throw new Error(
    'harness client deadline must exceed the native deadline it supervises',
  );
}

export const HOST_UNRESPONSIVE_CODE = 'host_unresponsive';

/** The terminal error a finite call reports when the host never answers. */
export const hostUnresponsiveError = (): ServiceError => ({
  code: HOST_UNRESPONSIVE_CODE,
  message: 'Exec stopped responding to this request. Reopen or retry to resync.',
  retryable: true,
  suggestedAction: { kind: 'retry', label: 'Try again' },
});

/** True when a value already satisfies the shared ServiceError contract. */
export const isServiceError = (value: unknown): value is ServiceError =>
  typeof value === 'object'
  && value !== null
  && typeof (value as ServiceError).code === 'string'
  && typeof (value as ServiceError).message === 'string'
  && typeof (value as ServiceError).retryable === 'boolean';

/** Normalize any rejection into the ServiceError contract. */
export const normalizeCommandError = (reason: unknown): ServiceError => {
  if (isServiceError(reason)) {
    return { ...reason, message: GENERIC_FAILURE_MESSAGE };
  }
  return {
    code: 'internal',
    message: GENERIC_FAILURE_MESSAGE,
    retryable: false,
  };
};

export interface FiniteCallHost {
  invoke: <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
  /** Reports that the host missed its deadline, for health/recovery surfaces. */
  onUnresponsive: (command: string) => void;
  /** Called with the normalized error when a command rejects. Optional so tests stay quiet. */
  onFailure?: (command: string, error: ServiceError) => void;
  timeoutMs?: number;
}

/**
 * Invoke a finite host command under a bounded deadline with normalized errors.
 *
 * Interactive commands (native pickers, permission prompts, OAuth) must NOT use
 * this: they legitimately wait on a human and have no wall-clock deadline.
 */
export function callFinite<T>(
  host: FiniteCallHost,
  command: string,
  args?: Record<string, unknown>,
): Promise<T> {
  const timeoutMs = host.timeoutMs ?? FINITE_COMMAND_TIMEOUT_MS;
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const watchdog = setTimeout(() => {
      if (settled) return;
      settled = true;
      host.onUnresponsive(command);
      reject(hostUnresponsiveError());
    }, timeoutMs);
    host.invoke<T>(command, args).then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(watchdog);
        resolve(value);
      },
      (reason: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(watchdog);
        const failure = normalizeCommandError(reason);
        try {
          host.onFailure?.(command, failure);
        } catch {
          // Failure reporting must never prevent settling the caller's promise.
        }
        reject(failure);
      },
    );
  });
}

/** Publish missed finite-call deadlines to the existing health/recovery path. */
const reportHostUnresponsive = (command: string): void => {
  log.error('finite command exceeded its deadline', { command, timeoutMs: FINITE_COMMAND_TIMEOUT_MS });
  metrics.inc('exec_app_ipc_timeouts_total', {});
  const payload: ServiceHealthPayload = {
    service: 'core',
    state: 'unavailable',
    message: 'Exec stopped responding.',
    retryable: true,
  };
  void emit(EVENTS.serviceHealth, payload).catch(() => {
    log.warn('host-unresponsive health could not be published');
  });
};

/** A rejected command is logged by name and error code only, never its arguments. */
const reportCommandFailure = (command: string, error: ServiceError): void => {
  log.warn('command failed', { command, code: error.code, retryable: error.retryable });
};

const FINITE_HOST = { invoke, onUnresponsive: reportHostUnresponsive, onFailure: reportCommandFailure };

export const invokeFinite = <T>(command: string, args?: Record<string, unknown>): Promise<T> =>
  callFinite<T>(FINITE_HOST, command, args);

/** Invoke a command whose deadline is composed with the Harness Host deadline. */
export const invokeHarness = <T>(command: string, args?: Record<string, unknown>): Promise<T> =>
  callFinite<T>(
    { ...FINITE_HOST, timeoutMs: HARNESS_COMMAND_TIMEOUT_MS },
    command,
    args,
  );
