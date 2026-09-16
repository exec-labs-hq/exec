/**
 * Finite host-call deadline tests.
 *
 * These cover the failure the backend cannot report on its own: an IPC round
 * trip that never completes. The contract is that the caller's loading state
 * always clears with a terminal, retryable error, and that the error never
 * claims the backend mutation was cancelled.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  callFinite,
  hostUnresponsiveError,
  HOST_UNRESPONSIVE_CODE,
  normalizeCommandError,
  type FiniteCallHost,
} from '../ui/platform/tauri/client.js';
import { errorMessage, type ServiceError } from '../ui/platform/tauri/operations.js';

const neverResolves = (): Promise<never> => new Promise<never>(() => {});

function host(overrides: Partial<FiniteCallHost> & Pick<FiniteCallHost, 'invoke'>): {
  host: FiniteCallHost;
  unresponsive: string[];
} {
  const unresponsive: string[] = [];
  return {
    unresponsive,
    host: {
      timeoutMs: 20,
      onUnresponsive: (command) => unresponsive.push(command),
      ...overrides,
    },
  };
}

test('a responsive host resolves and cancels the watchdog', async () => {
  const { host: deps, unresponsive } = host({
    invoke: async <T,>() => 'value' as unknown as T,
  });
  assert.equal(await callFinite<string>(deps, 'read_file'), 'value');
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.deepEqual(unresponsive, [], 'a completed call must not report unresponsiveness');
});

test('a host that never answers settles with a terminal retryable error', async () => {
  const { host: deps, unresponsive } = host({ invoke: neverResolves });
  const reason = await callFinite(deps, 'git_status').then(
    () => assert.fail('expected the watchdog to reject'),
    (error: unknown) => error as ServiceError,
  );
  assert.equal(reason.code, HOST_UNRESPONSIVE_CODE);
  assert.equal(reason.retryable, true);
  assert.equal(reason.suggestedAction?.kind, 'retry');
  assert.deepEqual(unresponsive, ['git_status'], 'health must be marked unresponsive');
});

test('the watchdog error never claims the mutation was cancelled', () => {
  const error = hostUnresponsiveError();
  assert.doesNotMatch(error.message, /cancel/i);
  assert.doesNotMatch(error.message, /stopped the|rolled back/i);
  assert.notEqual(error.code, 'cancelled');
});

test('a late host reply after the deadline does not settle the call twice', async () => {
  let release: (value: unknown) => void = () => {};
  const { host: deps } = host({
    invoke: <T,>() =>
      new Promise<T>((resolve) => {
        release = resolve as (value: unknown) => void;
      }),
  });
  const call = callFinite<string>(deps, 'load_workspace');
  await assert.rejects(call, (error: ServiceError) => error.code === HOST_UNRESPONSIVE_CODE);
  // The host answers after losing the race; this must be discarded silently.
  release('late value');
  await new Promise((resolve) => setTimeout(resolve, 20));
});

test('structured host errors retain recovery metadata but not backend diagnostics', async () => {
  const backendError: ServiceError = {
    code: 'conflict',
    message: 'The file changed on disk. Reopen it before saving.',
    retryable: false,
  };
  const { host: deps } = host({
    invoke: async <T,>(): Promise<T> => {
      throw backendError;
    },
  });
  const reason = await callFinite(deps, 'write_file').then(
    () => assert.fail('expected a rejection'),
    (error: unknown) => error as ServiceError,
  );
  assert.deepEqual(reason, {
    ...backendError,
    message: "Couldn't complete that action. Try again.",
  });
});

test('unstructured failures are normalized without exposing their reason', () => {
  assert.deepEqual(normalizeCommandError(new Error('host not ready')), {
    code: 'internal',
    message: "Couldn't complete that action. Try again.",
    retryable: false,
  });
  assert.equal(normalizeCommandError(undefined).message, "Couldn't complete that action. Try again.");
  assert.equal(normalizeCommandError('plain string').message, "Couldn't complete that action. Try again.");
});

test('backend diagnostics never reach a person', () => {
  const backendError: ServiceError = {
    code: 'invalid_request',
    message: 'The request payload could not be read: missing field `organizationId`',
    retryable: false,
  };

  assert.equal(
    normalizeCommandError(backendError).message,
    "Couldn't complete that action. Try again.",
  );
  assert.equal(
    errorMessage(backendError),
    "Couldn't complete that action. Try again.",
  );
});
