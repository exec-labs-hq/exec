import assert from 'node:assert/strict';
import test from 'node:test';
import { VoiceCaptureGate, type CaptureState } from '../src/voice-input/captureGate.js';
import { parseHostToVoiceInput } from '../src/voice-input/protocol.js';

test('dictation commands parse with a take id and an optional language tag', () => {
  assert.deepEqual(parseHostToVoiceInput({ t: 'dictation_start', take_id: 'a' }), { t: 'dictation_start', take_id: 'a' });
  assert.deepEqual(parseHostToVoiceInput({ t: 'dictation_start', take_id: 'a', language: 'pt-BR' }), { t: 'dictation_start', take_id: 'a', language: 'pt-BR' });
  assert.deepEqual(parseHostToVoiceInput({ t: 'dictation_stop', take_id: 'a' }), { t: 'dictation_stop', take_id: 'a' });
  assert.deepEqual(parseHostToVoiceInput({ t: 'dictation_retry', take_id: 'a' }), { t: 'dictation_retry', take_id: 'a' });
  assert.deepEqual(parseHostToVoiceInput({ t: 'dictation_cancel' }), { t: 'dictation_cancel' });
});

test('a malformed dictation command is refused before dispatch', () => {
  for (const bad of [
    { t: 'dictation_start' },
    { t: 'dictation_start', take_id: '' },
    { t: 'dictation_start', take_id: 'x'.repeat(65) },
    { t: 'dictation_start', take_id: 'a', language: 'english' },
    { t: 'dictation_start', take_id: 'a', language: 5 },
    { t: 'dictation_start', take_id: 'a', extra: 1 },
    { t: 'dictation_stop', take_id: 'a', extra: 1 },
    { t: 'dictation_retry' },
    { t: 'dictation_cancel', take_id: 'a' },
  ]) assert.equal(parseHostToVoiceInput(bad), null, JSON.stringify(bad));
});

function gate(overrides: Partial<CaptureState> = {}) {
  const config: Array<Record<string, boolean>> = [];
  const state: CaptureState = {
    voiceMuted: false, pttHeld: false, handsfreeLocked: false, captureWasOpen: false, shuttingDown: false,
    voiceBinding: null, liveInput: null, ...overrides,
  };
  const instance = new VoiceCaptureGate(state, () => undefined);
  const active = { engine: { config: (next: Record<string, boolean>) => { config.push(next); } } };
  return { state, instance, active, config };
}

test('dictation opens the microphone and ships every frame without opening a voice turn', () => {
  const touched: string[] = [];
  const { state, instance, active, config } = gate({ liveInput: { micOpened: () => touched.push('open'), micClosed: () => touched.push('close') } });
  state.dictating = true;
  instance.apply(active as never);
  assert.deepEqual(config, [{ muted: false }, { ship_all: true }]);
  assert.equal(instance.open, false, 'dictation is not a voice call');
  assert.deepEqual(touched, [], 'a call must not hear dictation');
});

test('when dictation ends the microphone closes and shipping returns to the call setting', () => {
  const { state, instance, active, config } = gate({ voiceBinding: { spokenReplies: false } });
  state.dictating = true;
  instance.apply(active as never);
  state.dictating = false;
  instance.apply(active as never);
  assert.deepEqual(config.slice(2), [{ muted: true }, { ship_all: false }]);
});

test('a spoken call keeps shipping every frame after dictation ends', () => {
  const { state, instance, active, config } = gate({ voiceBinding: { spokenReplies: true } });
  state.dictating = true;
  instance.apply(active as never);
  state.dictating = false;
  instance.apply(active as never);
  assert.deepEqual(config.at(-1), { ship_all: true });
});

test('shutting down never opens the microphone for dictation', () => {
  const { state, instance, active, config } = gate();
  state.dictating = true;
  state.shuttingDown = true;
  instance.apply(active as never);
  assert.deepEqual(config, [{ muted: true }]);
});
