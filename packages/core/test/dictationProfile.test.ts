import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadConfig } from '../src/config.js';
import { createDictationSession } from '../src/voice-input/dictationSession.js';
import type { VoiceInputToHost } from '../src/voice-input/protocol.js';
import { createGeminiVoiceAdapter } from '../src/voice/provider.js';
import type { EngineSubstrate } from '../src/voice/realtime/engineSubstrate.js';
import { FakeRealtimeSocket } from '../src/voice/realtime/socket.js';

const substrate = {
  onFrame: () => () => undefined,
  onSpeechStart: () => () => undefined,
  onSpeechEnd: () => () => undefined,
  play: () => undefined,
  flush: () => undefined,
} as unknown as EngineSubstrate;

/** Dictation uses the centralized Gemini 3.8 Live adapter over `/v1/voice/live`. */
function harness(voice = 'Puck') {
  const tokens: number[] = [];
  const sockets: FakeRealtimeSocket[] = [];
  const sent: VoiceInputToHost[] = [];
  let authGen = 10;
  const voiceAdapter = createGeminiVoiceAdapter({
    apiBaseUrl: 'http://127.0.0.1:8080',
    accessToken: async () => {
      const generation = ++authGen;
      tokens.push(generation);
      return { token: `jwt_${generation}`, generation };
    },
    socketFactory: () => {
      const s = new FakeRealtimeSocket();
      sockets.push(s);
      s.open();
      return s;
    },
  });
  const session = createDictationSession({
    substrate,
    voiceAdapter,
    cfg: loadConfig(),
    noiseReduction: 'near_field',
    model: 'gpt-realtime',
    voice,
    target: 'chat-1',
    isTarget: () => true,
    send: (m) => sent.push(m),
    publishUnavailable: () => undefined,
    newId: (() => {
      let n = 0;
      return () => `id-${++n}`;
    })(),
    lazy: false,
  });
  return { session, tokens, sockets, sent };
}

test('dictation runs, records usage, and rolls over on the centralized Gemini 3.8 Live adapter', async () => {
  const h = harness('ash');
  await h.session.start();
  assert.deepEqual(h.tokens, [11]);
  const start = h.sockets[0]!.sentFrames().find((f) => f.type === 'session.start');
  assert.equal(start.session.model, 'gemini-3.8-live');
  assert.equal(start.session.audio.output.voice, 'Puck', 'legacy OpenAI voice migrates to Puck');

  const started = h.sent.find((m) => m.t === 'realtime_session_started');
  assert.ok(started && started.t === 'realtime_session_started');
  assert.equal(started.provider, 'google');
  assert.equal(started.model, 'gemini-3.8-live');
  assert.equal(started.voice, 'Puck');
  assert.equal(started.auth_generation, 11);

  h.sockets[0]!.emit({ type: 'session.closed', reason: 'go_away', usage: { seconds: 3.5 } });
  h.sockets[0]!.close();
  for (let i = 0; i < 50 && h.sockets.length < 2; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(h.sockets.length, 2);
  assert.deepEqual(h.tokens, [11, 12]);

  const usage = h.sent.find((m) => m.t === 'realtime_usage');
  assert.ok(usage && usage.t === 'realtime_usage');
  assert.equal(usage.provider, 'google');
  assert.equal(usage.model, 'gemini-3.8-live');
  assert.equal(usage.audio_input_ms, 3500);

  const restarted = h.sent.filter((m) => m.t === 'realtime_session_started');
  assert.equal(restarted.length, 2);
  assert.equal(restarted[1]!.t === 'realtime_session_started' && restarted[1]!.auth_generation, 12);
  await h.session.stop();
});

test('only history receives a finalized transcript after the person leaves its chat', async () => {
  let target = true;
  const sockets: FakeRealtimeSocket[] = [];
  const sent: VoiceInputToHost[] = [];
  const voiceAdapter = createGeminiVoiceAdapter({
    apiBaseUrl: 'http://127.0.0.1:8080',
    accessToken: async () => 'jwt',
    socketFactory: () => {
      const s = new FakeRealtimeSocket();
      sockets.push(s);
      s.open();
      return s;
    },
  });
  const session = createDictationSession({
    substrate,
    voiceAdapter,
    cfg: loadConfig(),
    noiseReduction: 'near_field',
    model: 'gemini-3.8-live',
    target: 'chat-1',
    isTarget: () => target,
    send: (m) => sent.push(m),
    publishUnavailable: () => undefined,
    newId: () => 'id',
    lazy: false,
  });
  await session.start();
  sockets[0]!.emit({ type: 'session.input_transcript.delta', delta: 'hello' });
  sockets[0]!.emit({ type: 'session.usage.updated', usage: { seconds: 1 } });
  target = false;
  sockets[0]!.emit({ type: 'session.input_transcript.delta', delta: 'world' });
  await session.stop();
  const transcripts = sent.filter((m) => m.t === 'realtime_transcript');
  assert.equal(transcripts.length, 2);
  assert.equal(transcripts[0]!.text, 'hello');
  assert.equal(transcripts[0]!.history_only, undefined);
  assert.equal(transcripts[1]!.text, 'world');
  assert.equal(transcripts[1]!.history_only, true);
  const endedAt = sent.findIndex((m) => m.t === 'realtime_session_ended');
  assert.ok(endedAt >= 0 && endedAt < sent.indexOf(transcripts[1]!));
});
