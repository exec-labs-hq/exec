/**
 * LiveSession against the real GPT-Live service (feature: exec-live).
 *
 * Skipped unless EXEC_LIVE_SMOKE=1 and OPENAI_API_KEY are both set, because it spends a few
 * seconds of voice billing. Run it with:
 *   set -a; . ../../.env; set +a; EXEC_LIVE_SMOKE=1 npx tsx --test test/liveSmoke.test.ts
 *
 * It speaks a sentence to the service as audio (synthesised, so no microphone is needed) and checks
 * the whole path: the session starts, a delegation arrives carrying the sentence the person said,
 * a verified result sent back is spoken, and closing reports usage.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LIVE_SERVICE_URL, LiveSession, type Delegation } from '../src/voice/live/LiveSession.js';
import { LIVE_BYTES_PER_MS } from '../src/voice/live/protocol.js';

const key = process.env.OPENAI_API_KEY;
const enabled = process.env.EXEC_LIVE_SMOKE === '1' && key !== undefined && key !== '';
const skip = enabled ? false : 'set EXEC_LIVE_SMOKE=1 and OPENAI_API_KEY to run against the real service';

async function speak(text: string): Promise<Buffer> {
  const response = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'gpt-4o-mini-tts', voice: 'marin', input: text, response_format: 'pcm' }),
  });
  assert.ok(response.ok, `speech synthesis failed with ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

test('a spoken request becomes a delegation with the words, and the result is spoken back', { skip, timeout: 60_000 }, async () => {
  const pcm = await speak('Hey, can you check what files are in my project folder and tell me how many there are?');
  let audioBytes = 0;
  let spoken = '';
  const session = new LiveSession({
    url: LIVE_SERVICE_URL, model: 'gpt-live-1',
    instructions: 'Be concise. Delegate anything about files or the computer to the backend.',
    voice: 'marin',
    authorization: async () => key as string,
  });
  const delegated = new Promise<Delegation>((resolve) => {
    void session.connect({
      onAudio: (chunk) => { audioBytes += chunk.length; },
      onTranscript: (role, text) => { if (role === 'assistant') spoken += text; },
      onDelegation: resolve,
    }).then(async () => {
      const chunk = 100 * LIVE_BYTES_PER_MS;
      for (let i = 0; i < pcm.length; i += chunk) {
        session.sendAudio(pcm.subarray(i, i + chunk));
        await new Promise((r) => setTimeout(r, 100));
      }
      const silence = Buffer.alloc(chunk);
      for (let i = 0; i < 40; i += 1) {
        session.sendAudio(silence);
        await new Promise((r) => setTimeout(r, 100));
      }
    });
  });

  const delegation = await delegated;
  assert.match(delegation.request.toLowerCase(), /files/);
  assert.match(delegation.request.toLowerCase(), /project/);
  assert.ok(delegation.id.length > 0);

  session.append('thinking', delegation.id, '');
  void session.speak(delegation.id, 'I looked in the project folder. It has twelve files.');
  await new Promise((r) => setTimeout(r, 7_000));
  assert.match(spoken.toLowerCase(), /twelve|12/, `the result was not spoken: ${spoken}`);
  assert.ok(audioBytes > 0, 'no audio came back');

  const { usageSeconds } = await session.close();
  assert.ok(usageSeconds > 0, 'the service reported no usage');
});
