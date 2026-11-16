import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeVoiceInputMessage, parseHostToVoiceInput } from '../src/voice-input/protocol.js';

test('binding can ask for spoken replies, and anything but a boolean is refused', () => {
  const base = { t: 'bind_conversation', conversation_id: 'c' };
  assert.deepEqual(parseHostToVoiceInput({ ...base, spoken_replies: true }), { ...base, spoken_replies: true });
  assert.deepEqual(parseHostToVoiceInput({ ...base, spoken_replies: false }), { ...base, spoken_replies: false });
  assert.deepEqual(parseHostToVoiceInput(base), base, 'an older desktop that does not say stays transcription-only');
  for (const bad of ['true', 1, null, {}]) {
    assert.equal(parseHostToVoiceInput({ ...base, spoken_replies: bad }), null, JSON.stringify(bad));
  }
});

test('a binding may name no conversation, but a conversation id must still be a string', () => {
  assert.deepEqual(parseHostToVoiceInput({ t: 'bind_conversation', spoken_replies: true }), { t: 'bind_conversation', spoken_replies: true });
  assert.equal(parseHostToVoiceInput({ t: 'bind_conversation', conversation_id: 7 }), null);
  assert.equal(parseHostToVoiceInput({ t: 'unbind_conversation' }), null, 'unbinding still names the chat');
});

test('a delegation update carries its id, a known kind and text', () => {
  for (const kind of ['progress', 'say', 'status', 'done', 'failed']) {
    const message = { t: 'delegation_update', delegation_id: 'd', kind, text: 'ok' };
    assert.deepEqual(parseHostToVoiceInput(message), message);
  }
});

test('a malformed delegation update is refused before it reaches the voice', () => {
  const good = { t: 'delegation_update', delegation_id: 'd', kind: 'done', text: 'x' };
  for (const bad of [
    { ...good, kind: 'cancel' }, { ...good, kind: undefined }, { ...good, delegation_id: 7 },
    { ...good, text: 9 }, { ...good, text: 'x'.repeat(9000) }, { t: 'delegation_update' },
  ]) {
    assert.equal(parseHostToVoiceInput(bad), null, JSON.stringify(bad).slice(0, 80));
  }
});

test('spoken replies can be switched on the bound conversation', () => {
  assert.deepEqual(parseHostToVoiceInput({ t: 'set_spoken_replies', enabled: false }), { t: 'set_spoken_replies', enabled: false });
  assert.equal(parseHostToVoiceInput({ t: 'set_spoken_replies' }), null);
  assert.equal(parseHostToVoiceInput({ t: 'set_spoken_replies', enabled: 'yes' }), null);
});

test('the host can report that it is speaking, and a request with its delegation id', () => {
  const line = encodeVoiceInputMessage({ t: 'voice_snapshot', state: 'speaking', muted: false, hands_free: false });
  assert.equal(JSON.parse(line).state, 'speaking');
  const request = encodeVoiceInputMessage({
    t: 'realtime_transcript', conversation_id: 'c', realtime_session_id: 's',
    message_id: 's:request:d', text: 'how many files', created_at: 1, delegation_id: 'd',
  });
  assert.equal(JSON.parse(request).delegation_id, 'd');
});

test('the desktop can hang up the call, and that message carries nothing else', () => {
  assert.deepEqual(parseHostToVoiceInput({ t: 'end_call' }), { t: 'end_call' });
  assert.equal(parseHostToVoiceInput({ t: 'end_call', reason: 'x' }), null);
});

test('a call that is up between turns is a state the host can report', () => {
  const line = encodeVoiceInputMessage({ t: 'voice_snapshot', state: 'connected', muted: true, hands_free: false });
  assert.equal(JSON.parse(line).state, 'connected');
});

test('a held key with nothing said yet, hands-free under another state, and unheard talking can be reported', () => {
  const arming = JSON.parse(encodeVoiceInputMessage({ t: 'voice_snapshot', state: 'arming', muted: false, hands_free: false }));
  assert.equal(arming.state, 'arming');
  const speaking = JSON.parse(encodeVoiceInputMessage({ t: 'voice_snapshot', state: 'speaking', muted: false, hands_free: true }));
  assert.equal(speaking.hands_free, true);
  assert.deepEqual(JSON.parse(encodeVoiceInputMessage({ t: 'unheard_speech' })), { t: 'unheard_speech' });
});

test('a lesson line is a narrate message with an id and words, and nothing else', () => {
  assert.deepEqual(parseHostToVoiceInput({ t: 'narrate', id: 's1', text: 'This side is B.' }), {
    t: 'narrate', id: 's1', text: 'This side is B.',
  });
  for (const bad of [
    { t: 'narrate', id: '', text: 'x' },
    { t: 'narrate', id: 's1', text: '   ' },
    { t: 'narrate', id: 's1' },
    { t: 'narrate', id: 's1', text: 'x', voice: 'cedar' },
    { t: 'narrate', id: 5, text: 'x' },
  ]) assert.equal(parseHostToVoiceInput(bad), null, JSON.stringify(bad));
});

test('what happened to a lesson line is reported by id and phase', () => {
  const line = encodeVoiceInputMessage({ t: 'narration', id: 's1', phase: 'started' });
  assert.deepEqual(JSON.parse(line), { t: 'narration', id: 's1', phase: 'started' });
});
