import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FakeHost } from '../src/voice/fakeHost.js';
import type { AudioSubstrate } from '../src/voice/realtime/audioSubstrate.js';
import type { RealtimeSessionRecord, RolloverReason } from '../src/voice/realtime/session.js';
import { VoiceInputSession } from '../src/voice-input/session.js';

function createSubstrate() {
  let onFrame: ((pcm: Buffer) => void) | undefined;
  let onSpeechStart: (() => void) | undefined;
  const played: Buffer[] = [];
  const substrate: AudioSubstrate = {
    onFrame: (callback) => { onFrame = callback; },
    onSpeechStart: (callback) => { onSpeechStart = callback; },
    play: (pcm) => { played.push(pcm); },
    flush: () => {},
  };
  return {
    substrate,
    mic: (pcm: Buffer) => onFrame?.(pcm),
    speechStart: () => onSpeechStart?.(),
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
});
