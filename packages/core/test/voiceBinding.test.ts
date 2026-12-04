/**
 * The spoken call's voice is resolved in one place from every source. A stale OpenAI voice name, from
 * a saved preference, a command or the environment, must never reach Gemini.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { applyEnv, defaultConfig } from '../src/config.js';
import { resolveBinding, resolveCallVoice } from '../src/voice-input/binding.js';
import { normalizeVoiceModel } from '../src/voice/provider.js';
import type { VoiceBinding } from '../src/voice-input/hostTypes.js';

const defaults = (voice = 'Puck') => ({ model: 'gemini-4-live', voice });

function withEnv<T>(env: Record<string, string | undefined>, run: () => T): T {
  const before = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  try { return run(); } finally {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
}

/** What the shell sends and the core makes of it: the host's configured default, then the binding. */
function bind(env: Record<string, string | undefined>, requestedVoice: string | undefined, previous: VoiceBinding | null = null) {
  return withEnv(env, () => {
    const cfg = applyEnv(defaultConfig());
    return resolveBinding(previous, { conversationId: 'c1', voice: requestedVoice, spokenReplies: true }, { model: cfg.realtimeModel, voice: cfg.realtimeVoice });
  });
}

test('no saved voice and an OpenAI voice in the dictation environment still gets the Gemini default', () => {
  // The shell used to forward EXEC_REALTIME_VOICE as the person's pick; it sends no pick now.
  assert.equal(bind({ EXEC_LIVE_VOICE: undefined, EXEC_REALTIME_VOICE: 'cedar' }, undefined).voice, 'Puck');
});

test('the live voice environment applies when nothing was picked, and the dictation one never does', () => {
  assert.equal(bind({ EXEC_LIVE_VOICE: 'Sulafat', EXEC_REALTIME_VOICE: 'cedar' }, undefined).voice, 'Sulafat');
  assert.equal(bind({ EXEC_LIVE_VOICE: undefined, EXEC_REALTIME_VOICE: 'Kore' }, undefined).voice, 'Puck');
});

test('an explicitly picked Gemini voice wins over both environment variables', () => {
  assert.equal(bind({ EXEC_LIVE_VOICE: 'Sulafat', EXEC_REALTIME_VOICE: 'cedar' }, 'Kore').voice, 'Kore');
});

test('a legacy voice that still arrives as a pick migrates to the default, from a saved preference or a command', () => {
  for (const legacy of ['marin', 'cedar', 'alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse']) {
    assert.equal(bind({ EXEC_LIVE_VOICE: undefined }, legacy).voice, 'Puck', legacy);
    assert.equal(resolveCallVoice(legacy, 'Sulafat'), 'Puck', legacy);
  }
});

test('an unknown explicit voice is kept as given so that it fails visibly, not silently replaced', () => {
  assert.equal(resolveCallVoice('Nonsense', 'Puck'), 'Nonsense');
});

test('an empty pick keeps what the call already had, and a rebind without a pick does not reset it', () => {
  const first = bind({ EXEC_LIVE_VOICE: undefined }, 'Kore');
  assert.equal(first.voice, 'Kore');
  assert.equal(resolveBinding(first, { conversationId: 'c2', voice: '  ' }, defaults()).voice, 'Kore');
  assert.equal(resolveBinding(first, { conversationId: 'c2' }, defaults()).voice, 'Kore');
});

test('legacy model names migrate to gemini-4-live while spokenReplies resolves independently of voice', () => {
  const binding = resolveBinding(null, { conversationId: null, model: ' gpt-realtime-2 ', spokenReplies: undefined }, defaults('Aoede'));
  assert.deepEqual(binding, { conversationId: null, model: 'gemini-4-live', voice: 'Aoede', spokenReplies: false });
  assert.equal(resolveBinding(binding, { conversationId: null, spokenReplies: true }, defaults()).model, 'gemini-4-live');
});

test('the previous gemini-3.8-live pin, saved or in .env, migrates to gemini-4-live with or without a models/ prefix', () => {
  for (const model of ['gemini-3.8-live', 'models/gemini-3.8-live', ' gemini-3.8-live ']) {
    assert.equal(normalizeVoiceModel(model), 'gemini-4-live', model);
  }
  assert.equal(normalizeVoiceModel('models/gemini-4-live'), 'gemini-4-live');
  assert.equal(normalizeVoiceModel('models/gpt-realtime'), 'gemini-4-live');
  assert.equal(normalizeVoiceModel('gemini-9-future'), 'gemini-9-future', 'an unknown explicit value must still fail visibly');
});
