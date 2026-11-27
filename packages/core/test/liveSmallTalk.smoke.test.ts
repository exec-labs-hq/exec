/**
 * Conversation is answered by the voice itself, against the real GPT-Live service.
 *
 * Skipped unless EXEC_LIVE_SMOKE=1 and OPENAI_API_KEY are set, because it spends voice billing. Run:
 *   set -a; . ../../.env; set +a; EXEC_LIVE_SMOKE=1 npx tsx --test test/liveSmallTalk.smoke.test.ts
 *
 * Why it exists: with the old instructions the voice handed "how are you" to the delegate, said a
 * hand-off line, waited about two seconds for a delegate that called nothing, then answered. A
 * delegate run is the signal: conversation must produce none, work must produce a function call.
 * Model output varies, so each phrase is tried a few times and must pass every time.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { liveSkip as skip, openLiveCall, play, speak } from './support/liveService.js';

const RUNS = 3;
const LISTEN_MS = 6_000;

async function hear(phrase: string): Promise<{ spoken: string; delegateRuns: number; tools: string[] }> {
  const pcm = await speak(phrase);
  const result = { spoken: '', delegateRuns: 0, tools: [] as string[] };
  const session = await openLiveCall({
    onTranscript: (role, text) => { if (role === 'assistant') result.spoken += text; },
    onTool: (event) => {
      if (event.type === 'delegate_ended') result.delegateRuns += 1;
      if (event.type === 'tool_call') {
        result.tools.push(event.name);
        session.sendToolOutput(event.callId, JSON.stringify({ ok: true }));
        session.continueDelegate();
      }
    },
  });
  await play(session, pcm, LISTEN_MS);
  await session.close();
  return result;
}

for (const phrase of [
  "Hey, what's up, how are you doing?",
  'Thanks, that was really helpful!',
  'What can you do?',
  'What does Thanksgiving Day mean?',
  'Can you explain what an API is?',
]) {
  test(`"${phrase}" is answered by the voice with no delegate run`, { skip, timeout: 120_000 }, async () => {
    for (let run = 0; run < RUNS; run += 1) {
      const heard = await hear(phrase);
      assert.equal(heard.delegateRuns, 0, `run ${run}: handed to the delegate: ${heard.spoken}`);
      assert.ok(heard.spoken.trim() !== '', `run ${run}: the voice said nothing`);
      assert.doesNotMatch(heard.spoken, /[^\u0020-\u024F\u2000-\u206F\n]/, `run ${run}: not English: ${heard.spoken}`);
    }
  });
}

test('a request for work is still handed over with the person\'s words', { skip, timeout: 120_000 }, async () => {
  for (let run = 0; run < RUNS; run += 1) {
    const heard = await hear('Can you check how many files are in my project folder?');
    assert.deepEqual(heard.tools, ['start_task'], `run ${run}`);
  }
});

for (const phrase of ["What's the latest version of Node.js?", 'Why is my build failing?']) {
  test(`"${phrase}" is handed over with a function call, not answered from memory`, { skip, timeout: 120_000 }, async () => {
    for (let run = 0; run < RUNS; run += 1) {
      const heard = await hear(phrase);
      assert.deepEqual(heard.tools, ['start_task'], `run ${run}: ${heard.spoken}`);
      assert.doesNotMatch(heard.spoken.trim(), /^(let me check|one moment|hold on)[.!]?$/i, `run ${run}: only a waiting phrase`);
    }
  });
}
