import assert from 'node:assert/strict';
import test from 'node:test';
import {
  conversationFailureDisposition,
  maySynchronizeConversation,
} from '../ui/features/voice/runtime/conversation-recovery.js';

test('conversation synchronization waits for healthy runtime and current session context', () => {
  assert.equal(maySynchronizeConversation('recovering', true, true), false);
  assert.equal(maySynchronizeConversation('unavailable', true, true), false);
  assert.equal(maySynchronizeConversation('healthy', false, true), false);
  assert.equal(maySynchronizeConversation('healthy', true, false), false);
  assert.equal(maySynchronizeConversation('healthy', true, true), true);
});

test('a post-ready command rejection distinguishes an outage from a scoped retry', () => {
  assert.equal(
    conversationFailureDisposition([{ service: 'core', state: 'unavailable', message: 'Exec couldn’t start.', retryable: true }]),
    'global_recovery',
  );
  assert.equal(
    conversationFailureDisposition([{ service: 'core', state: 'healthy', message: 'Exec is ready.', retryable: false }]),
    'scoped_retry',
  );
});
