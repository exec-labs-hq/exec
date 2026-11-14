import assert from 'node:assert/strict';
import test from 'node:test';

import { applyEnv, defaultConfig } from '../src/config.js';
import { characterName, DEFAULT_VOICE, normalizeLegacyVoice, VOICE_CHARACTERS } from '../src/voice/characters.js';

test('all voice variants retain Baymax as their spoken identity', () => {
  assert.equal(DEFAULT_VOICE, 'Puck');
  assert.equal(characterName(null), 'Baymax');
  assert.match(VOICE_CHARACTERS[DEFAULT_VOICE]!.trait, /friendly and energetic/i);
  for (const [voice, character] of Object.entries(VOICE_CHARACTERS)) {
    assert.equal(characterName(voice), 'Baymax');
    assert.match(character.name, /^Baymax(?: [A-Z][a-z]+)?$/);
  }
  assert.equal(characterName('__proto__'), null);
  assert.equal(characterName('unknown'), null);
});

test('legacy provider choices follow the new default without accepting unknown IDs', () => {
  for (const voice of ['marin', 'cedar', 'alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse']) {
    assert.equal(normalizeLegacyVoice(voice), DEFAULT_VOICE);
  }
  assert.equal(normalizeLegacyVoice('Sulafat'), 'Sulafat');
  assert.equal(normalizeLegacyVoice('unknown'), 'unknown');
});

test('the live voice override takes precedence and legacy overrides migrate', () => {
  const previousLive = process.env.EXEC_LIVE_VOICE;
  const previousRealtime = process.env.EXEC_REALTIME_VOICE;
  try {
    delete process.env.EXEC_LIVE_VOICE;
    delete process.env.EXEC_REALTIME_VOICE;
    assert.equal(applyEnv(defaultConfig()).realtimeVoice, DEFAULT_VOICE);
    process.env.EXEC_REALTIME_VOICE = 'cedar';
    assert.equal(applyEnv(defaultConfig()).realtimeVoice, DEFAULT_VOICE);
    process.env.EXEC_REALTIME_VOICE = 'Kore'; // the dictation endpoint's setting is not a call voice
    assert.equal(applyEnv(defaultConfig()).realtimeVoice, DEFAULT_VOICE);
    process.env.EXEC_LIVE_VOICE = 'Sulafat';
    assert.equal(applyEnv(defaultConfig()).realtimeVoice, 'Sulafat');
  } finally {
    if (previousLive === undefined) delete process.env.EXEC_LIVE_VOICE;
    else process.env.EXEC_LIVE_VOICE = previousLive;
    if (previousRealtime === undefined) delete process.env.EXEC_REALTIME_VOICE;
    else process.env.EXEC_REALTIME_VOICE = previousRealtime;
  }
});
