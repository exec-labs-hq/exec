import assert from 'node:assert/strict';
import test from 'node:test';

import {
  encodeVoiceInputMessage,
  parseHostToVoiceInput,
  VOICE_INPUT_PROTOCOL_VERSION,
} from '../src/voice-input/protocol.js';

test('Voice Input Host accepts only its narrow command contract', () => {
  assert.deepEqual(
    parseHostToVoiceInput({
      t: 'bind_conversation',
      conversation_id: 'conversation-1',
      realtime_model: 'gemini-3.8-live',
    }),
    {
      t: 'bind_conversation',
      conversation_id: 'conversation-1',
      realtime_model: 'gemini-3.8-live',
    },
  );
});

test('Voice Input Host rejects retired coding commands', () => {
  for (const message of [
    { t: 'send_text', text: 'implement this' },
    { t: 'set_model_profile', profile: 'balanced' },
    { t: 'open_session', session_id: 'conversation-1' },
    { t: 'approve', id: 'approval-1', allow: true },
  ]) {
    assert.equal(parseHostToVoiceInput(message), null, `${message.t} must not cross the voice boundary`);
  }
});

test('Voice Input Host messages are newline-delimited and versioned', () => {
  assert.ok(Number.isSafeInteger(VOICE_INPUT_PROTOCOL_VERSION));
  const line = encodeVoiceInputMessage({
    t: 'ready',
    v: VOICE_INPUT_PROTOCOL_VERSION,
    voice_ok: true,
    engine_ok: true,
    realtime_model: 'gemini-3.8-live',
  });
  assert.equal(line.endsWith('\n'), true);
  assert.deepEqual(JSON.parse(line), {
    t: 'ready',
    v: VOICE_INPUT_PROTOCOL_VERSION,
    voice_ok: true,
    engine_ok: true,
    realtime_model: 'gemini-3.8-live',
  });
});
