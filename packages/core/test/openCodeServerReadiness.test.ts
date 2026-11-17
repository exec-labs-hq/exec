import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test, { type TestContext } from 'node:test';
import type { SpawnFn } from '../src/harness-host/transport/childProcessChannel.js';
import { OpenCodeServer, OpenCodeTransportError } from '../src/harness-host/transport/opencode.js';

function fixture(context: TestContext, dead = false, pending = false, attempts = 1) {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const calls: Array<{ url: string; signal: AbortSignal }> = [];
  context.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const signal = init.signal!;
    calls.push({ url: String(url), signal });
    if (pending) return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
    return new Response('{"healthy":true}', { status: 200 });
  });
  const children: Array<ReturnType<typeof makeChild>> = [];
  const argv: string[][] = [];
  function makeChild() {
    const child = Object.assign(new EventEmitter(), {
      pid: 4242, exitCode: null as number | null, signalCode: null as NodeJS.Signals | null,
      stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(),
      stop() { if (this.exitCode !== null) return; this.exitCode = 1; child.emit('exit', 1, null); },
      kill() { this.stop(); return true; },
    });
    return child;
  }
  let closed = 0;
  const spawnFn: SpawnFn = (_command, args) => {
    const child = makeChild();
    children.push(child); argv.push([...args]);
    if (dead) queueMicrotask(() => child.stop());
    return child as never;
  };
  let outcome: { server?: OpenCodeServer; error?: unknown } | undefined;
  const starting = OpenCodeServer.start({ command: 'owned-opencode', cwd: '/tmp', logTag: 'readiness',
    log: () => {}, spawnFn, startTimeoutMs: 5000, portAttempts: attempts,
    password: 'SyntheticServerPassword', onClosed: () => { closed += 1; } });
  void starting.then(server => { outcome = { server }; }, error => { outcome = { error }; });
  return { children, argv, calls, get outcome() { return outcome; }, get closed() { return closed; },
    async cleanup() {
      for (const child of children) child.stop();
      await outcome?.server?.close();
      context.mock.timers.reset();
    },
  };
}
async function ticks() {
  for (let i = 0; i < 8; i += 1) await new Promise<void>(resolve => setImmediate(resolve));
}

test('the owned child chooses its bound port before any authenticated health request', async context => {
  const f = fixture(context);
  try {
    await ticks();
    assert.deepEqual(f.argv[0].slice(-2), ['--port', '0']);
    assert.equal(f.calls.length, 0, 'never probe an unowned guessed port');
    f.children[0].stdout.write('startup log\nopencode server listen');
    await ticks();
    assert.equal(f.calls.length, 0, 'partial output cannot authorize a request');
    f.children[0].stdout.write('ing on http://127.0.0.1:42037\n');
    await ticks();
    assert.ok(f.outcome?.server);
    assert.equal(f.calls[0].url, 'http://127.0.0.1:42037/global/health');
  } finally { await f.cleanup(); }
});

test('physical exit promptly exhausts bounded startup attempts without advancing the clock', async context => {
  const f = fixture(context, true, false, 3);
  try {
    await ticks();
    assert.ok(f.outcome?.error instanceof OpenCodeTransportError);
    assert.equal(f.children.length, 3);
    assert.ok(f.children.every(child => child.exitCode !== null));
    assert.equal(f.calls.length, 0);
    assert.equal(f.closed, 0, 'failed starts must not retire a later adapter binding');
  } finally { await f.cleanup(); }
});

for (const address of ['http://example.test:42037', 'http://127.0.0.1:0',
  'http://127.0.0.1:65536', 'https://127.0.0.1:42037', 'http://user@127.0.0.1:42037',
  'http://127.0.0.1:42037/private']) {
  test(`invalid child address never receives credentials: ${address}`, async context => {
    const f = fixture(context);
    try {
      f.children[0].stdout.write(`opencode server listening on ${address}\n`);
      await ticks();
      assert.ok(f.outcome?.error instanceof OpenCodeTransportError);
      assert.equal(f.calls.length, 0);
      assert.equal(f.children[0].exitCode, 1);
    } finally { await f.cleanup(); }
  });
}

test('a child exit aborts an in-flight health probe before the startup deadline', async context => {
  const f = fixture(context, false, true);
  try {
    f.children[0].stdout.write('opencode server listening on http://127.0.0.1:42037\n');
    await ticks();
    assert.equal(f.calls.length, 1);
    f.children[0].stop();
    await ticks();
    assert.equal(f.calls[0].signal.aborted, true);
    assert.ok(f.outcome?.error instanceof OpenCodeTransportError);
  } finally { await f.cleanup(); }
});

test('the existing startup deadline bounds an otherwise silent live child', async context => {
  const f = fixture(context);
  try {
    context.mock.timers.tick(5000);
    await ticks();
    assert.ok(f.outcome?.error instanceof OpenCodeTransportError);
    assert.equal(f.children[0].exitCode, 1);
    assert.equal(f.calls.length, 0);
  } finally { await f.cleanup(); }
});

test('an oversized bind announcement fails without making a request', async context => {
  const f = fixture(context);
  try {
    f.children[0].stdout.write('opencode server listening on ' + 'x'.repeat(8193));
    await ticks();
    assert.ok(f.outcome?.error instanceof OpenCodeTransportError);
    assert.equal(f.calls.length, 0);
  } finally { await f.cleanup(); }
});

for (const fragmented of [false, true]) {
  test(`long diagnostic lines are discarded within bounds (fragmented: ${fragmented})`, async context => {
    const f = fixture(context);
    try {
      f.children[0].stdout.write('x'.repeat(9000) + (fragmented ? '' : '\n'));
      if (fragmented) f.children[0].stdout.write('ignored tail\n');
      f.children[0].stdout.write('opencode server listening on http://127.0.0.1:42037\n');
      await ticks();
      assert.ok(f.outcome?.server);
      assert.equal(f.calls.length, 1);
    } finally { await f.cleanup(); }
  });
}
