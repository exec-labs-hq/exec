import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ReliabilityError,
  isServiceError,
  isTerminalState,
  toServiceError,
  type ServiceError,
} from '../src/reliability/errors.js';

test('terminal states accept only contract terminal values', () => {
  for (const state of ['succeeded', 'failed', 'cancelled', 'timed_out']) {
    assert.equal(isTerminalState(state), true);
  }
  assert.equal(isTerminalState('running'), false);
  assert.equal(isTerminalState(null), false);
});

test('known service errors preserve safe boundary fields', () => {
  const payload: ServiceError = {
    code: 'unavailable',
    message: 'The local service is unavailable.',
    retryable: true,
    requestId: 'request-1',
    suggestedAction: { kind: 'restart_service', label: 'Restart service' },
  };
  const normalized = toServiceError(new ReliabilityError(payload, { cause: new Error('secret') }));
  assert.deepEqual(normalized, payload);
  assert.equal(isServiceError(normalized), true);
});

test('unknown failures never expose arbitrary exception text', () => {
  const normalized = toServiceError(new Error('token=do-not-leak'));
  assert.deepEqual(normalized, {
    code: 'internal',
    message: 'The request could not be completed.',
    retryable: false,
  });
  assert.doesNotMatch(normalized.message, /do-not-leak/);
});

test('callers may safely override correlation metadata', () => {
  const normalized = toServiceError('unknown', { requestId: 'request-2', operationId: 'op-2' });
  assert.equal(normalized.requestId, 'request-2');
  assert.equal(normalized.operationId, 'op-2');
});
