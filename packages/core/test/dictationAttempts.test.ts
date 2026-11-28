import assert from 'node:assert/strict';
import test from 'node:test';
import { DictationClient } from '../src/voice-input/dictationClient.js';
import { FakeRealtimeSocket } from '../src/voice/realtime/socket.js';
import { metrics } from '../src/metrics/index.js';

function setup() {
  const sockets: FakeRealtimeSocket[] = [];
  const results: string[] = [];
  const client = new DictationClient({
    url: () => 'ws://api.test/v1/dictation/live',
    authorization: async () => 'token',
    socketFactory: () => { const socket = new FakeRealtimeSocket(); sockets.push(socket); return socket; },
    finalBackstopMs: 20,
  });
  const handlers = { onFinal: (text: string) => results.push(text), onFailed: (reason: string) => results.push(reason) };
  const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
  return { client, sockets, handlers, results, tick };
}

test('timeout retires the socket and Retry cannot accept the original final', async (t) => {
  const failures = t.mock.method(metrics, 'inc', () => undefined);
  const { client, sockets, handlers, results, tick } = setup();
  try {
    client.startTake('desktop-take', undefined, handlers);
    await tick();
    const original = sockets[0]!;
    original.open();
    const originalId = original.sentFrames()[0].take as string;
    client.endTake();
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(original.closed, true, 'timeout must retire the original authority');
    assert.deepEqual(failures.mock.calls[0]?.arguments, ['exec_voice_failures_total', { reason: 'timeout' }]);
    client.startTake('desktop-take', undefined, handlers);
    await tick();
    const retry = sockets[1]!;
    retry.open();
    const retryId = retry.sentFrames()[0].take as string;
    assert.notEqual(retryId, originalId, 'wire identity belongs to an attempt, not the desktop take');
    original.emit({ type: 'take.final', take: originalId, text: 'stale original' });
    retry.emit({ type: 'take.final', take: originalId, text: 'stale replay' });
    assert.deepEqual(results, ['timeout']);
    retry.emit({ type: 'take.final', take: retryId, text: 'fresh retry' });
    assert.deepEqual(results, ['timeout', 'fresh retry']);
  } finally { client.close(); }
});

test('each wire attempt is unique even when the same desktop take uses a warm socket', async () => {
  const { client, sockets, handlers, results, tick } = setup();
  try {
    client.startTake('same-desktop-id', undefined, handlers);
    await tick();
    const socket = sockets[0]!;
    socket.open();
    const first = socket.sentFrames()[0].take as string;
    socket.emit({ type: 'take.final', take: first, text: 'first' });
    client.startTake('same-desktop-id', undefined, handlers);
    const second = socket.sentFrames().at(-1).take as string;
    assert.notEqual(first, second);
    socket.emit({ type: 'take.final', take: first, text: 'late first' });
    assert.deepEqual(results, ['first']);
    socket.emit({ type: 'take.final', take: second, text: 'second' });
    assert.deepEqual(results, ['first', 'second']);
  } finally { client.close(); }
});

for (const retire of ['timeout', 'dismissal'] as const) {
  test(`a delayed open after ${retire} sends no held frames`, async () => {
    const { client, sockets, handlers, results, tick } = setup();
    try {
      client.startTake('desktop-take', undefined, handlers);
      client.audio(Buffer.alloc(960, 7));
      await tick();
      const socket = sockets[0]!;
      if (retire === 'timeout') {
        client.endTake();
        await new Promise((resolve) => setTimeout(resolve, 60));
        assert.deepEqual(results, ['timeout']);
      } else client.cancelTake();
      socket.open();
      assert.deepEqual(socket.sent, [], 'retired capture must never upload on a late open');
    } finally { client.close(); }
  });
}
