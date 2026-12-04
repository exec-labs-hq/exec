import assert from 'node:assert/strict';
import test from 'node:test';
import { DictationClient, dictationUrl, type TakeHandlers } from '../src/voice-input/dictationClient.js';
import { FakeRealtimeSocket } from '../src/voice/realtime/socket.js';

function setup(overrides: { token?: () => Promise<string>; idleCloseMs?: number; finalBackstopMs?: number } = {}) {
  const sockets: Array<{ url: string; headers: Record<string, string>; socket: FakeRealtimeSocket }> = [];
  const client = new DictationClient({
    url: (language) => dictationUrl('http://api.test/', language),
    authorization: overrides.token ?? (async () => 'tok'),
    socketFactory: (url, headers) => {
      const socket = new FakeRealtimeSocket();
      sockets.push({ url, headers, socket });
      return socket;
    },
    ...(overrides.idleCloseMs === undefined ? {} : { idleCloseMs: overrides.idleCloseMs }),
    ...(overrides.finalBackstopMs === undefined ? {} : { finalBackstopMs: overrides.finalBackstopMs }),
  });
  const results: string[] = [];
  const handlers: TakeHandlers = { onFinal: (text) => results.push(`final:${text}`), onFailed: (reason) => results.push(`failed:${reason}`) };
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  return { client, sockets, results, handlers, tick };
}

test('the relay url swaps http for ws and carries a language only when one was chosen', () => {
  assert.equal(dictationUrl('https://api.exec.test/', undefined), 'wss://api.exec.test/v1/dictation/live');
  assert.equal(dictationUrl('http://127.0.0.1:8080', 'pt-BR'), 'ws://127.0.0.1:8080/v1/dictation/live?language=pt-BR');
});

test('frames sent while the socket is still connecting are held and sent in order once it opens', async () => {
  const { client, sockets, handlers, tick } = setup();
  client.startTake('t1', undefined, handlers);
  client.audio(Buffer.from([1, 0]));
  client.endTake();
  await tick();
  assert.equal(sockets.length, 1);
  assert.deepEqual(sockets[0]!.headers, { Authorization: 'Bearer tok' });
  assert.equal(sockets[0]!.socket.sent.length, 0, 'nothing may be sent before the socket opens');
  sockets[0]!.socket.open();
  assert.deepEqual(sockets[0]!.socket.sentFrames().map((frame) => frame.type), ['take.start', 'take.audio', 'take.end']);
  assert.equal(sockets[0]!.socket.sentFrames()[1].data, Buffer.from([1, 0]).toString('base64'));
});

test('the final text of the current take is delivered once', async () => {
  const { client, sockets, results, handlers, tick } = setup();
  client.startTake('t1', undefined, handlers);
  await tick();
  sockets[0]!.socket.open();
  client.endTake();
  sockets[0]!.socket.emit({ type: 'take.final', take: sockets[0]!.socket.sentFrames()[0].take, text: 'hello world' });
  sockets[0]!.socket.emit({ type: 'take.final', take: sockets[0]!.socket.sentFrames()[0].take, text: 'again' });
  assert.deepEqual(results, ['final:hello world']);
});

test('an answer to another take is ignored, so a late final can never be pasted for the wrong take', async () => {
  const { client, sockets, results, handlers, tick } = setup();
  client.startTake('t2', undefined, handlers);
  await tick();
  sockets[0]!.socket.open();
  sockets[0]!.socket.emit({ type: 'take.final', take: 'other-attempt', text: 'stale' });
  assert.deepEqual(results, []);
  sockets[0]!.socket.emit({ type: 'take.final', take: sockets[0]!.socket.sentFrames()[0].take, text: 'fresh' });
  assert.deepEqual(results, ['final:fresh']);
});

test('the warm socket is reused for the next take', async () => {
  const { client, sockets, handlers, tick } = setup();
  client.startTake('t1', undefined, handlers);
  await tick();
  sockets[0]!.socket.open();
  sockets[0]!.socket.emit({ type: 'take.final', take: sockets[0]!.socket.sentFrames()[0].take, text: 'one' });
  client.startTake('t2', undefined, handlers);
  await tick();
  assert.equal(sockets.length, 1);
  assert.notEqual(sockets[0]!.socket.sentFrames().at(-1).take, sockets[0]!.socket.sentFrames()[0].take);
});

test('a different language opens a new socket for that language', async () => {
  const { client, sockets, handlers, tick } = setup();
  client.startTake('t1', undefined, handlers);
  await tick();
  client.cancelTake();
  client.startTake('t2', 'hi', handlers);
  await tick();
  assert.equal(sockets.length, 2);
  assert.equal(sockets[1]!.url, 'ws://api.test/v1/dictation/live?language=hi');
  assert.equal(sockets[0]!.socket.closed, true);
});

test('a relay error frame fails the take with a closed reason, never the relay text', async () => {
  const { client, sockets, results, handlers, tick } = setup();
  client.startTake('t1', undefined, handlers);
  await tick();
  sockets[0]!.socket.open();
  sockets[0]!.socket.emit({ type: 'error', take: sockets[0]!.socket.sentFrames()[0].take, code: 'timeout' });
  client.startTake('t2', undefined, handlers);
  await tick();
  sockets[1]!.socket.open();
  sockets[1]!.socket.emit({ type: 'error', take: sockets[1]!.socket.sentFrames()[0].take, code: 'whatever the provider said' });
  assert.deepEqual(results, ['failed:timeout', 'failed:upstream']);
});

test('losing the socket mid-take fails the take, and the next take reconnects', async () => {
  const { client, sockets, results, handlers, tick } = setup();
  client.startTake('t1', undefined, handlers);
  await tick();
  sockets[0]!.socket.open();
  sockets[0]!.socket.close();
  assert.deepEqual(results, ['failed:upstream']);
  client.startTake('t2', undefined, handlers);
  await tick();
  assert.equal(sockets.length, 2);
});

test('a socket that never opens is reported offline', async () => {
  const { client, sockets, results, handlers, tick } = setup();
  client.startTake('t1', undefined, handlers);
  await tick();
  sockets[0]!.socket.fail(new Error('connect ECONNREFUSED'));
  assert.deepEqual(results, ['failed:offline']);
});

test('a 401 from the relay is reported as an authentication failure', async () => {
  const { client, sockets, results, handlers, tick } = setup();
  client.startTake('t1', undefined, handlers);
  await tick();
  sockets[0]!.socket.fail(new Error('Unexpected server response: 401'));
  assert.deepEqual(results, ['failed:auth']);
});

test('being signed out fails the take without opening a socket', async () => {
  const { client, sockets, results, handlers, tick } = setup({ token: () => Promise.reject(new Error('signed_out')) });
  client.startTake('t1', undefined, handlers);
  await tick();
  assert.deepEqual(results, ['failed:auth']);
  assert.equal(sockets.length, 0);
});

test('a relay that never answers fails the take at the backstop', async () => {
  const { client, sockets, results, handlers, tick } = setup({ finalBackstopMs: 20 });
  client.startTake('t1', undefined, handlers);
  await tick();
  sockets[0]!.socket.open();
  client.endTake();
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(results, ['failed:timeout']);
});

test('a long take earns a longer backstop than a short one', async () => {
  const { client, sockets, results, handlers, tick } = setup({ finalBackstopMs: 20 });
  client.startTake('t1', undefined, handlers);
  await tick();
  sockets[0]!.socket.open();
  // 4 seconds of speech adds 2 seconds, so the 20ms base cannot fire in the next 60ms.
  client.audio(Buffer.alloc(48_000 * 4));
  client.endTake();
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(results, []);
  client.cancelTake();
});

test('a cancelled take tells the relay and delivers nothing', async () => {
  const { client, sockets, results, handlers, tick } = setup();
  client.startTake('t1', undefined, handlers);
  await tick();
  sockets[0]!.socket.open();
  client.cancelTake();
  sockets[0]!.socket.emit({ type: 'take.final', take: sockets[0]!.socket.sentFrames()[0].take, text: 'late' });
  assert.equal(sockets[0]!.socket.sentFrames().at(-1).type, 'take.cancel');
  assert.deepEqual(results, []);
});

test('an idle socket is closed, and a take in flight keeps it open', async () => {
  const { client, sockets, handlers, tick } = setup({ idleCloseMs: 30 });
  client.startTake('t1', undefined, handlers);
  await tick();
  sockets[0]!.socket.open();
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(sockets[0]!.socket.closed, false, 'a take in flight must keep the socket');
  sockets[0]!.socket.emit({ type: 'take.final', take: sockets[0]!.socket.sentFrames()[0].take, text: 'x' });
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(sockets[0]!.socket.closed, true);
});
