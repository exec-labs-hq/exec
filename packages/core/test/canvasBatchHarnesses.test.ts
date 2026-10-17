/**
 * Canvas scoped sessions on the batch harnesses (Command Code, Antigravity CLI).
 * The capability reaches the registered `exec` stub only through the child environment.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import './support/keepEventLoopAlive.js';
import { AdapterError, type AdapterEventSink, type HarnessAdapter } from '../src/harness-host/adapter.js';
import { AntigravityCliAdapter } from '../src/harness-host/packs/antigravity_cli/index.js';
import { CommandCodeAdapter } from '../src/harness-host/packs/command_code/index.js';
import type { SpawnFn } from '../src/harness-host/transport/childProcessChannel.js';
import type { BatchProcessRequest } from '../src/harness-host/transport/batch.js';
import {
  canvasRequest, finiteChild, ordinaryRequest, ticks, withCanvasEnvironment, type FiniteChild,
} from './canvasChildExitFixture.js';

const TOKEN = 'OwnedCanvasRequestCapability';
const never = { timeout: 30_000 };

interface Spawned { command: string; args: readonly string[]; env: NodeJS.ProcessEnv; child: FiniteChild }

function harnesses() {
  return [
    ['command_code', (spawnFn: SpawnFn, runBatch: (r: BatchProcessRequest) => never, emit: AdapterEventSink) =>
      new CommandCodeAdapter({ emit, spawnFn, runBatch: runBatch as never,
        detectFn: async () => ({ installed: true, version: '1.5.0' }) })],
    ['antigravity_cli', (spawnFn: SpawnFn, runBatch: (r: BatchProcessRequest) => never, emit: AdapterEventSink) =>
      new AntigravityCliAdapter({ emit, spawnFn, runBatch: runBatch as never,
        detectFn: async () => ({ installed: true, version: '1.3.3', settingsPath: '/tmp/settings.json', settingsPresent: true }) })],
  ] as const;
}

function fixture(build: ReturnType<typeof harnesses>[number][1], exitOn: Parameters<typeof finiteChild>[0] = []) {
  const spawned: Spawned[] = [];
  const ordinary: BatchProcessRequest[] = [];
  const events: string[] = [];
  const spawnFn: SpawnFn = (command, args, options) => {
    const child = finiteChild(exitOn);
    spawned.push({ command, args, env: options.env ?? {}, child });
    return child as never;
  };
  const adapter: HarnessAdapter = build(spawnFn, ((r: BatchProcessRequest) => {
    ordinary.push(r);
    return Promise.resolve({ terminalState: 'succeeded', exitCode: 0, signal: null, stdout: 'ok', stderr: '',
      stdoutTruncated: false, stderrTruncated: false, durationMs: 1 });
  }) as never, (_id, event) => { events.push(JSON.stringify(event)); });
  return { adapter, spawned, ordinary, events };
}

for (const [harnessId, build] of harnesses()) {
  test(`${harnessId}: Canvas send carries the token only in the child environment`, never, async () => {
    await withCanvasEnvironment(async () => {
      const f = fixture(build);
      const ready = await f.adapter.create(canvasRequest());
      assert.equal(f.spawned.length, 0, 'create starts no process');
      await f.adapter.send(ready.session, 'draw a card');
      await ticks();
      assert.equal(f.spawned.length, 1);
      const run = f.spawned[0]!;
      assert.equal(run.env['EXEC_MCP_TOKEN'], TOKEN);
      // The persistent registration has no --canvas-only argument: this flag makes a scrubbed environment fail closed.
      assert.equal(run.env['EXEC_MCP_CANVAS_ONLY'], '1');
      assert.equal(run.env['EXEC_MCP_SOCKET'], '/tmp/owned-canvas.sock');
      assert.equal(run.env['EXEC_HARNESS_ID'], harnessId);
      const argv = JSON.stringify(run.args);
      assert.ok(!argv.includes(TOKEN), 'token never in argv');
      assert.match(argv, /canvas_render_jsx/, 'Canvas instructions are in the prompt');
      assert.match(argv, /The exec MCP server/, 'instructions name the registered server');
      assert.ok(!/dangerously|yolo|auto-accept|--trust/.test(argv));
      assert.ok(!f.events.join('').includes(TOKEN));
      run.child.stdout.write('done');
      run.child.stop();
      await ticks();
      await f.adapter.close(ready.session);
    });
  });

  test(`${harnessId}: ambient token is never inherited and ordinary chat gets none`, never, async () => {
    await withCanvasEnvironment(async () => {
      process.env['EXEC_MCP_TOKEN'] = 'AmbientProcessGlobalToken';
      try {
        const f = fixture(build);
        const ready = await f.adapter.create(ordinaryRequest());
        await f.adapter.send(ready.session, 'hello');
        await ticks();
        assert.equal(f.spawned.length, 0, 'ordinary chat keeps the supervised runner');
        const env = f.ordinary.find((r) => r.args.some((a) => a === 'hello' || a.endsWith('hello')))?.env ?? {};
        assert.equal(env['EXEC_MCP_TOKEN'], undefined);
        const canvas = await f.adapter.create(canvasRequest({ sessionId: '22222222-2222-4222-8222-222222222222' }));
        await f.adapter.send(canvas.session, 'x');
        await ticks();
        assert.equal(f.spawned[0]?.env['EXEC_MCP_TOKEN'], TOKEN);
        f.spawned[0]?.child.stop();
        await ticks();
      } finally { delete process.env['EXEC_MCP_TOKEN']; }
    });
  });

  test(`${harnessId}: Canvas without the stub or with a bad grant fails before any process`, never, async () => {
    const f = fixture(build);
    await assert.rejects(f.adapter.create(canvasRequest()), (e: unknown) =>
      e instanceof AdapterError && e.code === 'unsupported_capability' && !e.message.includes(TOKEN));
    await withCanvasEnvironment(async () => {
      await assert.rejects(f.adapter.create(canvasRequest({ mcpToken: 'bad token!' })), (e: unknown) =>
        e instanceof AdapterError && e.code === 'invalid_request' && !e.message.includes('bad token'));
    });
    assert.equal(f.spawned.length + f.ordinary.length, 0);
  });

  test(`${harnessId}: close is refused while the exact child lives, then a retry confirms exit`, never, async () => {
    await withCanvasEnvironment(async () => {
      const f = fixture(build); // the child ignores every signal
      const ready = await f.adapter.create(canvasRequest());
      await f.adapter.send(ready.session, 'draw');
      await ticks();
      const child = f.spawned[0]!.child;
      await assert.rejects(f.adapter.close(ready.session), 'close must not acknowledge a live child');
      assert.equal(child.alive, true);
      assert.equal(f.spawned.length, 1, 'no replacement child');
      child.exitOn.add('SIGKILL');
      await f.adapter.close(ready.session);
      assert.equal(child.signalCode, 'SIGKILL');
      await f.adapter.close(ready.session);
    });
  });
}
