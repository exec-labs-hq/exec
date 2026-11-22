/**
 * GeminiRealtimeHost & centralized VoiceProviderAdapter tests.
 *
 * Wire-level behaviour against a fake socket: no network, no credentials, no
 * audio device. Proves the `/v1/voice/live` Gemini 3.8 Live mapping, dictation
 * silent-audio + speech-end framing, and shared `RealtimeHost` seam conformance.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as flushTurn } from 'node:timers/promises';
import { createGeminiVoiceAdapter, VOICE_MODEL } from '../src/voice/provider.js';
import { GeminiRealtimeHost } from '../src/voice/realtime/GeminiRealtimeHost.js';
import { FakeRealtimeSocket } from '../src/voice/realtime/socket.js';
import type { RealtimeHostHandlers } from '../src/voice/realtimeHost.js';
import { LazyDictationSession } from '../src/voice-input/lazyDictationBuffer.js';
import { runHostConformance } from './support/hostConformance.js';

function makeHost(
  _handlers: RealtimeHostHandlers,
  opts?: { token?: string; deliverAudio?: boolean; voice?: string; model?: string },
) {
  const socket = new FakeRealtimeSocket();
  const host = new GeminiRealtimeHost({
    url: 'ws://127.0.0.1:8080/v1/voice/live',
    authorization: async () => ({ token: opts?.token ?? 'clerk-bearer-token', generation: 9 }),
    model: opts?.model ?? VOICE_MODEL,
    voice: opts?.voice ?? 'Puck',
    instructions: 'be helpful',
    ...(opts?.deliverAudio === undefined ? {} : { deliverAudio: opts.deliverAudio }),
    socketFactory: () => socket,
  });
  return { host, socket };
}

async function connect(
  handlers: RealtimeHostHandlers,
  opts?: { token?: string; deliverAudio?: boolean; voice?: string; model?: string },
) {
  const { host, socket } = makeHost(handlers, opts);
  const connected = host.connect(handlers);
  socket.open();
  await connected;
  return { host, socket };
}

test('connect sends allowlisted session.start with gemini-3.8-live and goes live', async () => {
  const { host, socket } = await connect({}, { model: 'gpt-realtime', voice: 'ash' });
  assert.equal(host.state, 'live');
  const start = socket.sentFrames().find((f) => f.type === 'session.start');
  assert.ok(start, 'session.start is the first frame');
  assert.equal(start.session.model, 'gemini-3.8-live', 'legacy model migrates to gemini-3.8-live');
  assert.equal(start.session.audio.output.voice, 'Puck', 'legacy OpenAI voice migrates to Puck');
  assert.equal(start.session.instructions, 'be helpful');
  assert.equal('tools' in start.session, false, 'dictation/no-tool sessions declare no tools');
});

test('centralized Gemini adapter dials /v1/voice/live with bearer auth and retains auth generation', async () => {
  const socket = new FakeRealtimeSocket();
  let seenUrl = '';
  let seenAuth = '';
  let seenMeta: { authGeneration?: number; model: string; voice: string } | null = null;
  const adapter = createGeminiVoiceAdapter({
    apiBaseUrl: 'https://api.exec.test/',
    accessToken: async () => ({ token: 'clerk_jwt_123', generation: 42 }),
    socketFactory: (url, headers) => {
      seenUrl = url;
      seenAuth = headers.Authorization;
      return socket;
    },
  });
  const host = adapter.createRealtimeHost({
    model: 'gpt-realtime',
    voice: 'Sulafat',
    instructions: 'transcribe',
    deliverAudio: false,
    onAuthenticated: (meta) => {
      seenMeta = meta;
    },
  });
  const c = host.connect({});
  socket.open();
  await c;
  assert.equal(seenUrl, 'wss://api.exec.test/v1/voice/live');
  assert.equal(seenAuth, 'Bearer clerk_jwt_123');
  assert.deepEqual(seenMeta, { authGeneration: 42, model: 'gemini-3.8-live', voice: 'Sulafat' });
  await host.close();
});

test('uplink PCM opens and closes segmented audio turns cleanly for Gemini VAD', async () => {
  const { host, socket } = await connect({}, { deliverAudio: false });
  host.sendAudio(Buffer.from([1, 2, 3, 4]));
  host.endAudioTurn();
  host.sendAudio(Buffer.from([5, 6]));
  const types = socket.sentFrames().map((f) => f.type);
  assert.deepEqual(types, [
    'session.start',
    'session.input_audio.speech_started',
    'session.input_audio.append',
    'session.input_audio.speech_stopped',
    'session.input_audio.mute',
    'session.input_audio.unmute',
    'session.input_audio.speech_started',
    'session.input_audio.append',
  ]);
  await host.close();
});

test('dictation mode suppresses downlink audio while delivering assembled final user transcripts', async () => {
  const played: Buffer[] = [];
  const seen: string[] = [];
  const { host, socket } = await connect(
    {
      onAudio: (pcm) => played.push(pcm),
      onTranscript: (role, text, final) => {
        if (final) seen.push(`${role}:${text}`);
      },
    },
    { deliverAudio: false },
  );
  socket.emit({ type: 'session.input_transcript.delta', delta: 'Refactor ' });
  socket.emit({ type: 'session.output_audio.delta', delta: Buffer.from([9, 8]).toString('base64') });
  socket.emit({ type: 'session.input_transcript.delta', delta: 'the parser' });
  socket.emit({ type: 'session.usage.updated', usage: { seconds: 2.5 } });
  assert.deepEqual(played, [], 'dictation must never play assistant speech aloud');
  assert.deepEqual(seen, ['user:Refactor the parser']);
  await host.close();
});

test('full RealtimeHost mode delivers downlink PCM and defers when_free injections until turn complete', async () => {
  const played: Buffer[] = [];
  const { host, socket } = await connect({ onAudio: (pcm) => played.push(pcm) });
  socket.emit({ type: 'session.output_audio.delta', delta: Buffer.from([9, 8, 7]).toString('base64') });
  assert.deepEqual(played, [Buffer.from([9, 8, 7])]);

  host.inject({ text: 'auth task done', floor: 'when_free', taskId: 't1' });
  assert.equal(socket.sentFrames().filter((f) => f.type === 'session.commentary.append').length, 0);

  socket.emit({ type: 'session.usage.updated', usage: { seconds: 1.2 } });
  const injected = socket.sentFrames().filter((f) => f.type === 'session.commentary.append');
  assert.equal(injected.length, 1);
  assert.equal(injected[0].content, 'auth task done');
  assert.equal(injected[0].result, true);
  await host.close();
});

test('now injections and barge-in claim the floor immediately while silent injections stay local', async () => {
  const { host, socket } = await connect({});
  socket.emit({ type: 'session.output_audio.delta', delta: Buffer.from([1, 2]).toString('base64') });
  const before = socket.sent.length;
  host.inject({ text: 'progress: 40%', floor: 'silent' });
  assert.equal(socket.sent.length, before);

  host.inject({ text: 'approval needed', floor: 'now' });
  const after = socket.sentFrames().slice(before);
  assert.ok(after.some((f) => f.type === 'session.input_audio.speech_started'));
  assert.ok(after.some((f) => f.type === 'session.commentary.append' && f.content === 'approval needed'));
  await host.close();
});

test('cancelResponse after endAudioTurn flushes userTranscript and unmutes before speech_started', async () => {
  const seen: string[] = [];
  const { host, socket } = await connect({
    onTranscript: (role, text, final) => {
      if (final) seen.push(`${role}:${text}`);
    },
  });
  host.sendAudio(Buffer.from([1, 2]));
  host.endAudioTurn();
  socket.emit({ type: 'session.input_transcript.delta', delta: 'Stop and listen' });
  socket.emit({ type: 'session.output_audio.delta', delta: Buffer.from([3, 4]).toString('base64') });
  const before = socket.sent.length;
  host.cancelResponse();
  assert.deepEqual(seen, ['user:Stop and listen']);
  assert.deepEqual(
    socket.sentFrames().slice(before).map((f) => f.type),
    ['session.input_audio.unmute', 'session.input_audio.speech_started'],
  );
  await host.close();
});

test('connect rejects with error state when socket closes before open and triggers LazyDictationSession failure', async () => {
  const direct = makeHost({});
  const pending = direct.host.connect({});
  await flushTurn();
  direct.socket.close();
  await assert.rejects(pending, /closed before it started/);
  assert.equal(direct.host.state, 'error');

  const { host, socket } = makeHost({});
  let frameCb: ((pcm: Buffer) => void) | undefined;
  let unavailable = 0;
  let drained = 0;
  const lazy = new LazyDictationSession({
    substrate: { onFrame: (cb) => { frameCb = cb; return () => undefined; } },
    makeSession: () => ({ start: () => host.connect({}), stop: () => host.close(), sendAudio: () => { drained += 1; }, bargeIn: () => undefined, discardPending: () => undefined }),
    onUnavailable: () => { unavailable += 1; },
  });
  await lazy.start();
  frameCb?.(Buffer.from([1, 2, 3, 4]));
  await flushTurn();
  socket.close();
  await flushTurn();
  assert.equal(unavailable, 1, 'LazyDictationSession must fail visibly on pre-open close');
  assert.equal(drained, 0, 'LazyDictationSession must not drain pre-roll into a closed socket');
});

test('multi-tool response.event batch emits all tickets before a single trailing response.create', async () => {
  const { host, socket } = await connect({
    onToolCall: async (call) => ({ callId: call.callId, accepted: true, taskId: `t_${call.callId}` }),
  });
  const before = socket.sent.length;
  const emitToolDone = (callId: string, title: string) =>
    socket.emit({
      type: 'response.event',
      delegation_id: 'voice_live',
      event: {
        type: 'response.output_item.done',
        item: {
          type: 'function_call',
          call_id: callId,
          name: 'start_task',
          arguments: JSON.stringify({ title, instruction: title }),
        },
      },
    });
  emitToolDone('call_a', 'First');
  emitToolDone('call_b', 'Second');
  socket.emit({
    type: 'response.event',
    delegation_id: 'voice_live',
    event: { type: 'response.completed', response: { id: 'resp_1', status: 'completed', output: [] } },
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  const after = socket.sentFrames().slice(before);
  assert.deepEqual(
    after.map((f) => f.type),
    ['response.item.create', 'response.item.create', 'response.create'],
  );
  await host.close();
});

runHostConformance('GeminiRealtimeHost', () => {
  const socket = new FakeRealtimeSocket();
  let host: GeminiRealtimeHost;
  return {
    async connect(onToolCall) {
      host = new GeminiRealtimeHost({
        url: 'ws://127.0.0.1:8080/v1/voice/live',
        authorization: async () => 'token',
        instructions: 'route tasks',
        socketFactory: () => socket,
      });
      const c = host.connect({
        onToolCall: (call) => onToolCall(call.name, call.args),
      });
      socket.open();
      await c;
      return host;
    },
    async emitStartTask(args) {
      const rawArgs = JSON.stringify(args);
      const item = { type: 'function_call', id: 'call_1', call_id: 'call_1', name: 'start_task', arguments: rawArgs };
      for (const event of [
        { type: 'response.output_item.added', output_index: 0, item: { ...item, arguments: '' } },
        { type: 'response.function_call_arguments.delta', item_id: 'call_1', output_index: 0, delta: rawArgs },
        { type: 'response.output_item.done', output_index: 0, item },
        { type: 'response.completed', response: { id: 'resp_1', status: 'completed', output: [item] } },
      ]) {
        socket.emit({ type: 'response.event', delegation_id: 'voice_live', event });
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
    },
    spokenTurns() {
      return socket.sentFrames().filter((f) => f.type === 'response.create').length;
    },
    answeredWithTicket() {
      const out = socket.sentFrames().find((f) => f.type === 'response.item.create');
      if (!out) return false;
      const parsed = JSON.parse(out.item.output) as { accepted?: boolean; taskId?: string };
      return parsed.accepted === true && parsed.taskId === 'task-1';
    },
  };
});
