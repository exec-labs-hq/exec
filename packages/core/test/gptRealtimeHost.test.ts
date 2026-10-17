/**
 * GptRealtimeHost (feature 2026-07-27-realtime-voice-host, T7).
 *
 * Wire-level behaviour against a fake socket: no network, no credentials, no
 * audio device. Proves the OpenAI realtime protocol mapping and that the host
 * honours the seam via the shared conformance suite.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GptRealtimeHost } from '../src/voice/realtime/GptRealtimeHost.js';
import { FakeRealtimeSocket } from '../src/voice/realtime/socket.js';
import type { RealtimeHostHandlers } from '../src/voice/realtimeHost.js';
import { runHostConformance } from './support/hostConformance.js';

function makeHost(_handlers: RealtimeHostHandlers, opts?: { secret?: string }) {
  const socket = new FakeRealtimeSocket();
  const host = new GptRealtimeHost({
    model: 'gpt-realtime',
    voice: 'ash',
    noiseReduction: 'near_field',
    turnDetection: 'server_vad',
    instructions: 'be helpful',
    getClientSecret: async () => ({ value: opts?.secret ?? 'ephemeral-secret', expiresAt: 0, model: '', voice: '' }),
    socketFactory: () => socket,
  });
  return { host, socket };
}

async function connect(handlers: RealtimeHostHandlers) {
  const { host, socket } = makeHost(handlers);
  const connected = host.connect(handlers);
  socket.open();
  await connected;
  return { host, socket };
}

test('connect sends session.update with the fixed config and goes live', async () => {
  const { host, socket } = await connect({});
  assert.equal(host.state, 'live');
  const update = socket.sentFrames().find((f) => f.type === 'session.update');
  assert.ok(update, 'session.update is the first frame');
  assert.deepEqual(update.session.output_modalities, ['audio']);
  assert.equal(update.session.max_output_tokens, 'inf');
  assert.equal(update.session.audio.output.voice, 'ash');
  assert.equal(update.session.audio.input.format.rate, 24000);
  assert.equal(update.session.tools.length, 0);
  assert.equal(update.session.tool_choice, 'none');
});

test('a never-used long-lived key never appears: only the ephemeral secret is sent', async () => {
  const socket = new FakeRealtimeSocket();
  let headerAuth = '';
  const host = new GptRealtimeHost({
    model: 'gpt-realtime',
    voice: 'ash',
    noiseReduction: 'near_field',
    turnDetection: 'server_vad',
    instructions: 'x',
    getClientSecret: async () => ({ value: 'ek_ephemeral_123', expiresAt: 0, model: '', voice: '' }),
    socketFactory: (_url, headers) => {
      headerAuth = headers.Authorization;
      return socket;
    },
  });
  const c = host.connect({});
  socket.open();
  await c;
  assert.equal(headerAuth, 'Bearer ek_ephemeral_123');
});

test('uplink PCM is base64-appended to the input buffer', async () => {
  const { host, socket } = await connect({});
  host.sendAudio(Buffer.from([1, 2, 3, 4]));
  const append = socket.sentFrames().find((f) => f.type === 'input_audio_buffer.append');
  assert.equal(append.audio, Buffer.from([1, 2, 3, 4]).toString('base64'));
});

test('downlink audio deltas are decoded and delivered as PCM', async () => {
  const played: Buffer[] = [];
  const { socket } = await connect({ onAudio: (pcm) => played.push(pcm) });
  socket.emit({ type: 'response.output_audio.delta', delta: Buffer.from([9, 8, 7]).toString('base64') });
  assert.deepEqual(played, [Buffer.from([9, 8, 7])]);
});

test('a completion injected while the model speaks waits for response.done', async () => {
  const { host, socket } = await connect({});
  socket.emit({ type: 'response.created' }); // model is speaking
  host.inject({ text: 'auth task done', floor: 'when_free' });

  // Nothing injected yet: it is deferred.
  assert.equal(socket.sentFrames().filter((f) => f.item?.role === 'system').length, 0);

  socket.emit({ type: 'response.done' });
  const sys = socket.sentFrames().filter((f) => f.item?.role === 'system');
  assert.equal(sys.length, 1);
  assert.match(sys[0].item.content[0].text, /auth task done/);
});

test('a permission injection interrupts the current response immediately', async () => {
  const { host, socket } = await connect({});
  socket.emit({ type: 'response.created' });
  const before = socket.sent.length;
  host.inject({ text: 'task needs approval to delete a branch', floor: 'now' });
  const after = socket.sentFrames().slice(before);
  assert.ok(after.some((f) => f.type === 'response.cancel'), 'the current response was cancelled');
  assert.ok(after.some((f) => f.item?.role === 'system'), 'the permission item was injected');
});

test('silent injections never reach the model', async () => {
  const { host, socket } = await connect({});
  const before = socket.sent.length;
  host.inject({ text: 'progress: 40%', floor: 'silent' });
  assert.equal(socket.sent.length, before, 'silent items are UI-only');
});

test('barge-in cancels speech without injecting anything', async () => {
  const { host, socket } = await connect({});
  socket.emit({ type: 'response.created' });
  host.cancelResponse();
  const cancels = socket.sentFrames().filter((f) => f.type === 'response.cancel');
  assert.equal(cancels.length, 1);
});

test('barge-in while idle does not send an invalid provider cancellation', async () => {
  const { host, socket } = await connect({});
  host.cancelResponse();
  assert.equal(socket.sentFrames().filter((f) => f.type === 'response.cancel').length, 0);
});

test('a provider error frame releases deferred work without tearing down the session', async () => {
  const { host, socket } = await connect({});
  socket.emit({ type: 'response.created' });
  host.inject({ text: 'task finished', floor: 'when_free' });
  socket.emit({ type: 'error', error: { message: 'no active response' } });
  assert.equal(host.state, 'live');
  assert.ok(socket.sentFrames().some((f) => f.item?.content?.[0]?.text === 'task finished'));
});

test('user transcript from input transcription surfaces for the UI', async () => {
  const seen: string[] = [];
  const { socket } = await connect({ onTranscript: (role, text, final) => seen.push(`${role}:${text}:${final}`) });
  socket.emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'build the parser' });
  assert.deepEqual(seen, ['user:build the parser:true']);
});

test('response usage is emitted once with provider token details', async () => {
  const seen: unknown[] = [];
  const { socket } = await connect({ onUsage: (usage) => seen.push(usage) });
  socket.emit({
    type: 'response.done',
    response: {
      id: 'resp-1',
      usage: {
        input_tokens: 11,
        output_tokens: 7,
        total_tokens: 18,
        input_token_details: { cached_tokens: 2, audio_tokens: 9 },
        output_token_details: { audio_tokens: 6 },
      },
    },
  });
  assert.deepEqual(seen, [{
    requestId: 'resp-1',
    inputTokens: 11,
    outputTokens: 7,
    cachedReadTokens: 2,
    audioInputTokens: 9,
    audioOutputTokens: 6,
    totalTokens: 18,
  }]);
});

test('a malformed frame does not crash the conversation', async () => {
  const { host, socket } = await connect({});
  assert.doesNotThrow(() => socket.emit('not json'));
  assert.equal(host.state, 'live');
});

// Shared seam conformance.
runHostConformance('GptRealtimeHost', () => {
  const socket = new FakeRealtimeSocket();
  let host: GptRealtimeHost;
  return {
    async connect(onToolCall) {
      host = new GptRealtimeHost({
        model: 'gpt-realtime',
        voice: 'ash',
        noiseReduction: 'near_field',
        turnDetection: 'server_vad',
        instructions: 'x',
        getClientSecret: async () => ({ value: 's', expiresAt: 0, model: '', voice: '' }),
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
      socket.emit({
        type: 'response.function_call_arguments.done',
        call_id: 'c1',
        name: 'start_task',
        arguments: JSON.stringify(args),
      });
      await new Promise((r) => setImmediate(r));
    },
    spokenTurns() {
      return socket.sentFrames().filter((f) => f.type === 'response.create').length;
    },
    answeredWithTicket() {
      return socket.sentFrames().some((f) => f.item?.type === 'function_call_output');
    },
  };
});
