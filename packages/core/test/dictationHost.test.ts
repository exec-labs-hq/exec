import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { WebSocketServer } from 'ws';
import { createLazyDictation } from '../src/voice-input/dictationHost.js';
import type { Runtime } from '../src/voice-input/hostTypes.js';

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

test('account retirement closes the warm socket and rebuilds a controller authorized as B', async () => {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const billed: string[] = [];
  const logs: string[] = [];
  const listeners = new Set<(pcm: Buffer) => void>();
  server.on('connection', (socket, request) => {
    socket.on('message', (raw) => {
      const frame = JSON.parse(raw.toString()) as { type: string; take?: string };
      if (frame.type === 'take.start') {
        billed.push(request.headers.authorization!);
        socket.send(JSON.stringify({ type: 'take.final', take: frame.take, text: 'done' }));
      }
    });
  });
  let account = 'A';
  const lazy = createLazyDictation({
    token: async () => account,
    mic: () => true,
    send: () => undefined,
    log: (message) => logs.push(message),
  });
  const active = {
    apiBaseUrl: `http://127.0.0.1:${address.port}`,
    engine: { onFrame: (listener: (pcm: Buffer) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    } },
  } as unknown as Runtime;
  try {
    const connectedA = once(server, 'connection');
    const first = lazy.get(active);
    first.start('desktop-a', undefined);
    const [socketA] = await connectedA;
    await once(socketA, 'message');
    await tick();
    const closedA = once(socketA, 'close');
    lazy.dispose();
    await closedA;
    assert.equal(listeners.size, 0);
    assert.deepEqual(logs, ['dictation controller retired']);
    assert.equal(logs.some((line) => /Bearer|done/.test(line)), false);
    account = 'B';
    const second = lazy.get(active);
    assert.notEqual(second, first, 'account B needs a fresh microphone subscription and controller');
    const connectedB = once(server, 'connection');
    second.start('desktop-b', undefined);
    const [socketB] = await connectedB;
    await once(socketB, 'message');
    assert.deepEqual(billed, ['Bearer A', 'Bearer B']);
    assert.equal(listeners.size, 1);
  } finally {
    lazy.dispose();
    for (const socket of server.clients) socket.terminate();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
