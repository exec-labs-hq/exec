/** REV-024: a finished Pi tool call must not pin its arguments for the rest of the session. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { recordingV2Sink, setup, type Recorded } from './support/piReplayHarness.js';

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('Pi releases a tool call input snapshot once the completed item is durable', async () => {
  const events: Recorded[] = [];
  const harness = setup(undefined, recordingV2Sink(events));
  const ready = await harness.adapter.create({
    sessionId: 'snapshot-release',
    bindingGeneration: 1,
    threadId: 'thread-1',
    worktreePath: '/tmp/exec-worktree',
    transcriptProtocol: 'v2',
  });
  const snapshots = (ready.session as unknown as { toolSnapshots: Map<string, unknown> }).toolSnapshots;
  await harness.adapter.send(ready.session, 'Run the fixture', { execTurnId: 'exec-turn-1' });
  await harness.channel.replay(JSON.stringify({
    type: 'tool_execution_start', toolCallId: 'tool-held', toolName: 'bash', args: { command: 'ls' },
  }));
  await tick();
  assert.equal(snapshots.size, 1, 'a running call keeps its input for the completed item');
  await harness.channel.replay(JSON.stringify({
    type: 'tool_execution_end', toolCallId: 'tool-held', toolName: 'bash', isError: false, result: { output: 'ok' },
  }));
  await tick();
  assert.equal(snapshots.size, 0, 'a finished call must not pin its arguments');
});
