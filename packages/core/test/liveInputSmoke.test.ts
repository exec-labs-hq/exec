/**
 * The whole spoken conversation against the real GPT-Live service (feature: exec-live).
 *
 * Skipped unless EXEC_LIVE_SMOKE=1, OPENAI_API_KEY and EXEC_LIVE_URL are set: it spends a few seconds
 * of voice billing. Synthesised speech stands in for the microphone, so no audio device is needed.
 *
 * The call always goes through the Exec API relay: function calling needs a delegate model, and the
 * relay is what supplies it, so the provider cannot be dialled directly. Serve the relay locally
 * (a `voicelive.Relay` mounted on any port, started with the same key), then:
 *   set -a; . ../../.env; set +a; EXEC_LIVE_SMOKE=1 EXEC_LIVE_URL=ws://127.0.0.1:18099/v1/voice/live \
 *     npx tsx --test test/liveInputSmoke.test.ts
 * Set EXEC_LIVE_TOKEN to the sign-in bearer when the relay is the real API.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LiveVoiceInput } from '../src/voice/live/LiveVoiceInput.js';
import type { BackendTask } from '../src/voice/live/LiveCall.js';
import { LIVE_BYTES_PER_MS } from '../src/voice/live/protocol.js';
import { FakeEngine, tick } from './support/liveHarness.js';

const key = process.env.OPENAI_API_KEY;
const relayUrl = process.env.EXEC_LIVE_URL;
const enabled = process.env.EXEC_LIVE_SMOKE === '1' && !!key && !!relayUrl;
const skip = enabled ? false : 'set EXEC_LIVE_SMOKE=1, OPENAI_API_KEY and EXEC_LIVE_URL (a running relay) to run against the real service';

async function speak(text: string): Promise<Buffer> {
  const response = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'gpt-4o-mini-tts', voice: 'marin', input: text, response_format: 'pcm' }),
  });
  assert.ok(response.ok, `speech synthesis failed with ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

async function until(condition: () => boolean, ms: number, what: string): Promise<void> {
  const deadline = Date.now() + ms;
  while (!condition()) {
    assert.ok(Date.now() < deadline, `timed out waiting for ${what}`);
    await tick(50);
  }
}

test('ask by voice, hand the request over, hear the result spoken, hang up with usage', { skip, timeout: 90_000 }, async () => {
  const engine = new FakeEngine();
  const requests: BackendTask[] = [];
  const said: string[] = [];
  const events: string[] = [];
  const input = new LiveVoiceInput({
    substrate: engine,
    url: relayUrl as string,
    authorization: async () => process.env.EXEC_LIVE_TOKEN ?? 'dev',
    voice: 'marin',
    newId: () => 'smoke_session',
    onSessionStarted: () => events.push('started'),
    onSessionEnded: (_id, reason, seconds) => events.push(`ended:${reason}:${seconds > 0 ? 'billed' : 'free'}`),
    onRequest: (task) => requests.push(task),
    onSpeaking: (speaking) => events.push(speaking ? 'speaking' : 'quiet'),
    onTranscript: (role, text) => { if (role === 'assistant') said.push(text); },
    onUnavailable: () => events.push('unavailable'),
  });
  input.start();

  // The person holds the key and speaks.
  const pcm = await speak('Hey, can you check how many files are in my project folder?');
  input.micOpened();
  const chunk = 100 * LIVE_BYTES_PER_MS;
  for (let i = 0; i < pcm.length; i += chunk) {
    engine.mic(pcm.subarray(i, i + chunk));
    await tick(100);
  }
  input.micClosed();

  await until(() => requests.length > 0, 20_000, 'the request to be handed over');
  assert.match(requests[0]!.request.toLowerCase(), /files/);
  assert.match(requests[0]!.request.toLowerCase(), /project/);

  // The desktop reports back. Only this is what the voice may say about the work.
  input.update(requests[0]!.id, 'progress', 'Looking in the project folder.');
  input.update(requests[0]!.id, 'done', 'The project folder has twelve files.');
  await until(() => /twelve|12/i.test(said.join(' ')), 20_000, 'the result to be spoken');

  assert.ok(events.includes('speaking'), 'the voice was heard speaking');
  assert.ok(engine.played.some((chunk) => chunk.some((byte) => byte !== 0)), 'audio was played');
  assert.ok(!said.join(' ').toLowerCase().includes('thirty'), 'the voice invented nothing');

  await input.stop();
  assert.ok(events.some((e) => e === 'ended:stopped:billed'), `usage was reported: ${events.join(',')}`);
  assert.ok(!events.includes('unavailable'));
});

test('the voice stays silent until spoken to', { skip, timeout: 60_000 }, async () => {
  const engine = new FakeEngine();
  const events: string[] = [];
  const input = new LiveVoiceInput({
    substrate: engine,
    url: relayUrl as string,
    authorization: async () => process.env.EXEC_LIVE_TOKEN ?? 'dev',
    voice: null,
    newId: () => 'quiet_session',
    onSessionStarted: () => events.push('started'),
    onSessionEnded: () => events.push('ended'),
    onRequest: () => events.push('request'),
    onSpeaking: (speaking) => events.push(speaking ? 'speaking' : 'quiet'),
    onUnavailable: () => events.push('unavailable'),
  });
  input.start();
  input.micOpened();
  await until(() => events.includes('started'), 15_000, 'the call to connect');
  for (let i = 0; i < 40; i += 1) {
    engine.mic(Buffer.alloc(100 * LIVE_BYTES_PER_MS));
    await tick(100);
  }
  assert.ok(!events.includes('speaking'), `the voice spoke unprompted: ${events.join(',')}`);
  assert.ok(!events.includes('request'));
  await input.stop();
});
