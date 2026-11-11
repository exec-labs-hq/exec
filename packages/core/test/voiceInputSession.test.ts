import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FakeHost } from '../src/voice/fakeHost.js';
import type { AudioSubstrate } from '../src/voice/realtime/audioSubstrate.js';
import type { RealtimeSessionRecord, RolloverReason } from '../src/voice/realtime/session.js';
import { VoiceInputSession } from '../src/voice-input/session.js';

function createSubstrate() {
  const frameSubscribers = new Set<(pcm: Buffer) => void>();
  const speechSubscribers = new Set<() => void>();
  const played: Buffer[] = [];
  const substrate: AudioSubstrate = {
    onFrame: (callback) => {
      frameSubscribers.add(callback);
      return () => frameSubscribers.delete(callback);
    },
    onSpeechStart: (callback) => {
      speechSubscribers.add(callback);
      return () => speechSubscribers.delete(callback);
    },
    play: (pcm) => { played.push(pcm); },
    flush: () => {},
  };
  return {
    substrate,
    mic: (pcm: Buffer) => frameSubscribers.forEach((callback) => callback(pcm)),
    speechStart: () => speechSubscribers.forEach((callback) => callback()),
    subscriptionCount: () => frameSubscribers.size + speechSubscribers.size,
    played,
  };
}

test('Voice Input Session forwards only final user transcripts and owns no coding task dependency', async () => {
  const host = new FakeHost();
  const transcripts: string[] = [];
  const started: RealtimeSessionRecord[] = [];
  const ended: Array<{ id: string; reason: RolloverReason }> = [];
  const audio = createSubstrate();

  const session = new VoiceInputSession({
    substrate: audio.substrate,
    credentials: { mint: async () => ({ value: 'ephemeral', expiresAt: 0, model: '', voice: '' }) } as never,
    config: {
      model: 'gpt-realtime',
      voice: 'ash',
      turnDetection: 'server_vad',
      noiseReduction: 'near_field',
      instructions: 'Transcribe the user task. Do not call tools.',
      surface: 'console',
    },
    onSessionStarted: (record) => started.push(record),
    onSessionEnded: (id, reason) => ended.push({ id, reason }),
    onTranscript: (record) => transcripts.push(record.text),
    newId: () => 'voice-session-1',
    now: () => 1,
    makeHost: () => host,
  });

  await session.start();
  audio.mic(Buffer.from([1, 2]));
  assert.deepEqual(host.sentAudio, [Buffer.from([1, 2])]);

  host.emitTranscript('assistant', 'I will not be delivered');
  host.emitTranscript('user', 'Refactor the parser');
  assert.deepEqual(transcripts, ['Refactor the parser']);
  assert.equal(started.length, 1);

  await session.stop();
  assert.deepEqual(ended, [{ id: 'voice-session-1', reason: 'shutdown' }]);
  assert.equal(audio.subscriptionCount(), 0, 'stopping a voice session must release engine subscriptions');
});

test('stopping dictation retires an in-flight connection before it can publish Started', async () => {
  const host = new FakeHost();
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const connect = host.connect.bind(host);
  host.connect = async (handlers) => { await pending; await connect(handlers); };
  const started: RealtimeSessionRecord[] = [];
  const session = new VoiceInputSession({
    substrate: createSubstrate().substrate,
    credentials: {} as never,
    config: { model: 'm', voice: 'v', turnDetection: 'server_vad', noiseReduction: 'near_field', instructions: '', surface: 'console' },
    makeHost: () => host, newId: () => 'old', onSessionStarted: (record) => started.push(record),
    onSessionEnded: () => undefined, onTranscript: () => undefined,
  });
  const starting = session.start();
  let stopped = false;
  const stopping = session.stop().then(() => { stopped = true; });
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(stopped, false, 'the pending connection belongs to retirement');
  } finally {
    release();
    await Promise.all([starting, stopping]);
  }
  assert.equal(host.state, 'closed');
  assert.deepEqual(started, []);
});
