import { invoke } from '@tauri-apps/api/core';
import { emit } from '@tauri-apps/api/event';
import {
  HARNESS_CLIENT_DEADLINE_MS,
  HARNESS_NATIVE_DEADLINE_MS,
} from '../../../../../packages/core/src/harness-host/deadlines.js';
import { EVENTS, type ServiceHealthPayload } from './event-contract.js';
import { GENERIC_FAILURE_MESSAGE, type ServiceError } from './operations.js';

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
        reject(normalizeCommandError(reason));
      },
    );
  });
}

/** Publish missed finite-call deadlines to the existing health/recovery path. */
const reportHostUnresponsive = (command: string): void => {
  console.error(`[ipc] finite command '${command}' exceeded ${FINITE_COMMAND_TIMEOUT_MS}ms`);
  const payload: ServiceHealthPayload = {
    service: 'core',
    state: 'unavailable',
    message: 'Exec stopped responding.',
    retryable: true,
  };
  void emit(EVENTS.serviceHealth, payload).catch(() => {
    console.error('[ipc] host-unresponsive health could not be published');
  });
};

export const invokeFinite = <T>(command: string, args?: Record<string, unknown>): Promise<T> =>
  callFinite<T>({ invoke, onUnresponsive: reportHostUnresponsive }, command, args);

/** Invoke a command whose deadline is composed with the Harness Host deadline. */
export const invokeHarness = <T>(command: string, args?: Record<string, unknown>): Promise<T> =>
  callFinite<T>(
    { invoke, onUnresponsive: reportHostUnresponsive, timeoutMs: HARNESS_COMMAND_TIMEOUT_MS },
    command,
    args,
  );
