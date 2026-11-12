/**
 * A follow-up on a finished task starts a new task, against the real GPT-Live service.
 *
 * Skipped unless EXEC_LIVE_SMOKE=1 and OPENAI_API_KEY are set, because it spends voice billing. Run:
 *   set -a; . ../../.env; set +a; EXEC_LIVE_SMOKE=1 npx tsx --test test/liveFollowUp.smoke.test.ts
 *
 * Why it exists: a person asked for Anthropic's latest release, heard the result, then asked "and
 * what about the release yesterday, the 10th". The voice said "checking that", but the delegate model
 * answered from the earlier result with no function call, so no task was started and a guess was
 * spoken. See `delegateInstructions.ts`. Model output varies, so it must pass every run.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { taskAdmissionOutput } from '../src/voice/live/taskAdmission.js';
import { liveSkip as skip, openLiveCall, play, speak } from './support/liveService.js';

const RUNS = 3;
const RESULT = "I checked Anthropic's newsroom and the Claude release notes. Claude Fable 5.2 and Mythos 5.2 launched on November 9. "
  + 'Opus 5.5 came out on September 22 and Haiku 5.5 on October 7.';

test('a follow-up about a finished task is handed over as a new task', { skip, timeout: 300_000 }, async () => {
  const first = await speak('Can you please check the latest update and release on Anthropic Claude?');
  const followUp = await speak("Okay, and what about Anthropic's latest release yesterday, the 10th?");
  for (let run = 0; run < RUNS; run += 1) {
    const calls: string[][] = [[], []];
    let turn = 0;
    const session = await openLiveCall({
      onTool: (event) => {
        if (event.type !== 'tool_call') return;
        calls[turn]!.push(event.name);
        const output = event.name === 'start_task' ? taskAdmissionOutput('started') : { ok: true };
        session.sendToolOutput(event.callId, JSON.stringify(output));
        session.continueDelegate();
      },
    });
    await play(session, first, 5_000);
    // Told exactly as `TaskVoice` tells a finished task, then given time to be spoken.
    session.append('commentary', null, `Update on the work you started: ${RESULT}`);
    await play(session, Buffer.alloc(0), 20_000);
    turn = 1;
    await play(session, followUp, 7_000);
    await session.close();
    assert.deepEqual(calls[0], ['start_task'], `run ${run}: the first request`);
    assert.ok(calls[1]!.includes('start_task'), `run ${run}: the follow-up started no task: ${JSON.stringify(calls[1])}`);
  }
});
