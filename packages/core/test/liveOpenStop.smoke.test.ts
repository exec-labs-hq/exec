/**
 * Showing Exec's screens and stopping spoken work route to `open` and `stop_task`, against the real
 * GPT-Live service, and neither takes over a request that belongs to the coding agent.
 *
 * Skipped unless EXEC_LIVE_SMOKE=1 and OPENAI_API_KEY are set, because it spends voice billing. Run:
 *   set -a; . ../../.env; set +a; EXEC_LIVE_SMOKE=1 npx tsx --test test/liveOpenStop.smoke.test.ts
 * Model output varies, so each case must pass every run.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { taskAdmissionOutput } from '../src/voice/live/taskAdmission.js';
import { liveSkip as skip, openLiveCall, play, speak } from './support/liveService.js';

const RUNS = 2;

interface Call { name: string; args: string }

/** Each phrase on its own call, after an earlier request started a task, as a real call would have. */
async function route(phrase: string): Promise<Call[]> {
  const opener = await speak('Please run the tests in my project.');
  const ask = await speak(phrase);
  const calls: Call[][] = [[], []];
  let turn = 0;
  const session = await openLiveCall({
    onTool: (event) => {
      if (event.type !== 'tool_call') return;
      calls[turn]!.push({ name: event.name, args: event.arguments });
      const output = event.name === 'start_task' ? taskAdmissionOutput('started')
        : event.name === 'stop_task' ? { ok: true, stopped: 'run the tests', stillRunning: 0 } : { ok: true };
      session.sendToolOutput(event.callId, JSON.stringify(output));
      session.continueDelegate();
    },
  });
  // Long enough for the reply to the opener to finish, so the phrase is heard as its own turn.
  await play(session, opener, 12_000);
  turn = 1;
  await play(session, ask, 10_000);
  await session.close();
  return calls[1]!;
}

const CASES: Array<[string, (calls: Call[]) => boolean]> = [
  ['Show me my Loops.', (calls) => calls.some((c) => c.name === 'open' && /"screen":\s*"loops"/.test(c.args))],
  ['Open the voice settings.', (calls) => calls.some((c) => c.name === 'open' && /voice_settings/.test(c.args))],
  ['Can you show me that task?', (calls) => calls.some((c) => c.name === 'open' && /latest_task/.test(c.args))],
  ['Actually, stop that task, I changed my mind.', (calls) => calls.some((c) => c.name === 'stop_task')],
  ['Show me the diff of my last commit.', (calls) => calls.some((c) => c.name === 'start_task') && !calls.some((c) => c.name === 'open')],
  ['How is that task going?', (calls) => calls.some((c) => c.name === 'task_status') && !calls.some((c) => c.name === 'stop_task')],
];

for (const [phrase, expected] of CASES) {
  test(`"${phrase}"`, { skip, timeout: 300_000 }, async () => {
    for (let run = 0; run < RUNS; run += 1) {
      const calls = await route(phrase);
      assert.ok(expected(calls), `run ${run}: ${JSON.stringify(calls)}`);
    }
  });
}
