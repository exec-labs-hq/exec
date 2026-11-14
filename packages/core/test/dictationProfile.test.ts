import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createDictationSession } from '../src/voice-input/dictationSession.js';
import type { RealtimeCredentials } from '../src/voice/realtime/credentials.js';
import { FakeRealtimeSocket } from '../src/voice/realtime/socket.js';
import type { EngineSubstrate } from '../src/voice/realtime/engineSubstrate.js';
import type { VoiceInputToHost } from '../src/voice-input/protocol.js';
import { loadConfig } from '../src/config.js';

const substrate = {
  onFrame: () => () => undefined, onSpeechStart: () => () => undefined, play: () => undefined, flush: () => undefined,
} as unknown as EngineSubstrate;

/** Dictation is OpenAI realtime: its profile comes from the server minter, never from the spoken-call voice. */
function harness(resolvedVoices: string[]) {
  const mints: unknown[] = [];
  const sockets: FakeRealtimeSocket[] = [];
  const sent: VoiceInputToHost[] = [];
  let mintCount = 0;
  const credentials = {
    mint: async (profile: unknown) => {
      mints.push(profile);
      const voice = resolvedVoices[Math.min(mintCount++, resolvedVoices.length - 1)]!;
      return { value: 'ek', expiresAt: 0, model: 'gpt-realtime', voice };
    },
  } as unknown as RealtimeCredentials;
  const session = createDictationSession({
    substrate, credentials, cfg: loadConfig(), noiseReduction: 'near_field', model: 'gpt-realtime',
    target: 'chat-1', isTarget: () => true, send: (m) => sent.push(m), publishUnavailable: () => undefined,
    newId: (() => { let n = 0; return () => `id-${++n}`; })(),
    socketFactory: () => { const s = new FakeRealtimeSocket(); sockets.push(s); s.open(); return s; },
  });
  return { session, mints, sockets, sent };
}

test('dictation requests the server default voice and runs, records and rolls over on the resolved OpenAI profile', async () => {
  const h = harness(['ash', 'verse']);
  await h.session.start();
  assert.deepEqual(h.mints, [{ model: 'gpt-realtime' }], 'no spoken-call voice is requested');
  const update = h.sockets[0]!.sentFrames().find((f) => f.type === 'session.update');
  assert.equal(update.session.audio.output.voice, 'ash');
  const started = h.sent.find((m) => m.t === 'realtime_session_started');
  assert.ok(started && started.t === 'realtime_session_started');
  assert.equal(started.voice, 'ash');
  assert.equal(started.provider, 'openai');

  h.sockets[0]!.emit({ type: 'response.done', response: { id: 'r1', usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } });
  const usage = h.sent.find((m) => m.t === 'realtime_usage');
  assert.ok(usage && usage.t === 'realtime_usage');
  assert.equal(usage.model, 'gpt-realtime');

  h.sockets[0]!.close(); // transport loss: rollover mints again
  for (let i = 0; i < 50 && h.sockets.length < 2; i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.sockets.length, 2);
  assert.deepEqual(h.mints, [{ model: 'gpt-realtime' }, { model: 'gpt-realtime' }]);
  assert.equal(h.sockets[1]!.sentFrames().find((f) => f.type === 'session.update').session.audio.output.voice, 'verse');
  const restarted = h.sent.filter((m) => m.t === 'realtime_session_started');
  assert.equal(restarted.length, 2);
  assert.equal(restarted[1]!.t === 'realtime_session_started' && restarted[1]!.voice, 'verse');
  for (const frame of h.sockets.flatMap((s) => s.sent)) assert.doesNotMatch(frame, /Puck|Achird|Sulafat/);
  await h.session.stop();
});

test('a transcript from a chat the person has left is still dropped', async () => {
  let target = true;
  const h = harness(['ash']);
  const sent: VoiceInputToHost[] = [];
  const session = createDictationSession({
    substrate, credentials: { mint: async () => ({ value: 'ek', expiresAt: 0, model: 'gpt-realtime', voice: 'ash' }) } as unknown as RealtimeCredentials,
    cfg: loadConfig(), noiseReduction: 'near_field', model: 'gpt-realtime', target: 'chat-1', isTarget: () => target,
    send: (m) => sent.push(m), publishUnavailable: () => undefined, newId: () => 'id',
    socketFactory: () => { const s = new FakeRealtimeSocket(); h.sockets.push(s); s.open(); return s; },
  });
  await session.start();
  const done = { type: 'conversation.item.input_audio_transcription.completed', transcript: 'hello' };
  h.sockets[0]!.emit(done);
  target = false;
  h.sockets[0]!.emit(done);
  assert.equal(sent.filter((m) => m.t === 'realtime_transcript').length, 1);
  await session.stop();
});
