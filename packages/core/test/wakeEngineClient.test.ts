import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { EngineClient, type EngineChildLike } from '../src/audio/engineClient.js';
import {
  encodeControl,
  encodeMessage,
  MAX_MODEL_PATH_LEN,
  MSG_CONTROL,
  parseCoreControl,
  parseEngineControl,
  PROTOCOL_VERSION,
  WireFrameDecoder,
  type CoreToEngineControl,
  type EngineToCoreControl,
} from '../src/protocol/engine.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

class FakeWakeEngine {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly child: EngineChildLike & { emitExit(code: number | null): void };
  readonly configured: Promise<Extract<CoreToEngineControl, { t: 'config' }>>;
  private readonly decoder = new WireFrameDecoder();
  private readonly seen: CoreToEngineControl[] = [];

  constructor() {
    const emitter = new EventEmitter();
    const { promise, resolve } = deferred<Extract<CoreToEngineControl, { t: 'config' }>>();
    this.configured = promise;
    this.stdin.on('data', (chunk: Buffer) => {
      for (const frame of this.decoder.push(chunk)) {
        if (frame.type !== MSG_CONTROL) continue;
        const parsed = parseCoreControl(JSON.parse(frame.payload.toString('utf8')));
        if (!parsed) continue;
        this.seen.push(parsed);
        if (parsed.t === 'config') resolve(parsed);
        if (parsed.t === 'hello') {
          const reply: EngineToCoreControl = { t: 'ready', v: PROTOCOL_VERSION, aec: 'webrtc' };
          this.stdout.write(encodeMessage(MSG_CONTROL, Buffer.from(JSON.stringify(reply), 'utf8')));
        }
        if (parsed.t === 'shutdown') {
          setImmediate(() => emitter.emit('exit', 0, null));
        }
      }
    });
    this.child = Object.assign(emitter, {
      pid: 7777,
      stdin: this.stdin,
      stdout: this.stdout,
      kill: () => {
        emitter.emit('exit', null, 'SIGKILL');
        return true;
      },
      emitExit: (code: number | null) => {
        emitter.emit('exit', code, null);
      },
    }) as unknown as EngineChildLike & { emitExit(code: number | null): void };
  }
}

test('wake protocol fields roundtrip and enforce path length bounds', () => {
  const cfg: CoreToEngineControl = { t: 'config', wake_listen: true, wake_model_dir: '/models/wake' };
  assert.deepEqual(parseCoreControl(JSON.parse(JSON.stringify(cfg))), cfg);
  assert.ok(encodeControl(cfg).length > 5);

  const overlong = 'a'.repeat(MAX_MODEL_PATH_LEN + 1);
  assert.deepEqual(parseCoreControl({ t: 'config', wake_listen: true, wake_model_dir: overlong }), {
    t: 'config',
    wake_listen: true,
  });

  const wakeEv: EngineToCoreControl = { t: 'event', kind: 'wake', confidence: 0.94 };
  const failEv: EngineToCoreControl = { t: 'event', kind: 'wake_failed' };
  assert.deepEqual(parseEngineControl(JSON.parse(JSON.stringify(wakeEv))), wakeEv);
  assert.deepEqual(parseEngineControl(JSON.parse(JSON.stringify(failEv))), failEv);
  assert.equal(parseEngineControl({ t: 'event', kind: 'mystery' }), null);
});

test('crash and respawn re-sends wake config, and turning wake off while down updates respawn config', async () => {
  const engines: FakeWakeEngine[] = [];
  let nextSpawned = deferred<FakeWakeEngine>();
  const client = new EngineClient({
    binaryPath: 'fake-exec-audiod',
    spawnFn: () => {
      const e = new FakeWakeEngine();
      engines.push(e);
      nextSpawned.resolve(e);
      return e.child;
    },
    respawnDelaysMs: [1],
  });
  client.onError(() => undefined);

  client.config({ muted: true, wake_listen: true, wake_model_dir: '/models/wake' });
  await client.start();
  assert.deepEqual(await engines[0]!.configured, {
    t: 'config',
    muted: true,
    wake_listen: true,
    wake_model_dir: '/models/wake',
  });

  nextSpawned = deferred<FakeWakeEngine>();
  engines[0]!.child.emitExit(1);
  const respawned1 = await nextSpawned.promise;
  assert.deepEqual(await respawned1.configured, {
    t: 'config',
    muted: true,
    wake_listen: true,
    wake_model_dir: '/models/wake',
  });

  nextSpawned = deferred<FakeWakeEngine>();
  respawned1.child.emitExit(1);
  client.config({ wake_listen: false });
  const respawned2 = await nextSpawned.promise;
  assert.equal((await respawned2.configured).wake_listen, false);

  await client.stop();
});
