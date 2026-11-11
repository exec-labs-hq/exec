import assert from 'node:assert/strict';
import test from 'node:test';
import { setup, tick, startTask } from './support/liveHarness.js';

test('stop fences a pending dial and waits until its old socket closes', async () => {
  let authorize!: (token: string) => void;
  const credential = new Promise<string>((resolve) => { authorize = resolve; });
  const { input, board, requests, events } = setup({ authorization: () => credential });
  input.micOpened();
  await tick(1);
  let finished = false;
  const retiring = input.stop().then(() => { finished = true; });
  try {
    await tick(1);
    assert.equal(finished, false, 'retirement must include the pending dial');
  } finally {
    authorize('old-account');
  }
  await retiring;
  for (const socket of board.sockets) startTask(socket, 'late', 'old account work');
  await tick(10);
  assert.deepEqual(requests, []);
  assert.equal(events.some((event) => event.startsWith('started:')), false);
  assert.ok(board.sockets.every((socket) => socket.closed));
});
