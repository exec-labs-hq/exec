import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { VoxAccessTokenHolder } from '../src/voice-input/accessToken.js';
import { dispatchVoiceCommand, type CommandPorts } from '../src/voice-input/hostCommands.js';
import { attachHostInput } from '../src/voice-input/hostInput.js';
import type { Runtime, VoiceHostState } from '../src/voice-input/hostTypes.js';
import type { WakeStatus } from '../src/voice-input/protocol.js';
import { parseHostToVoiceInput } from '../src/voice-input/protocolParse.js';
import { WakeListening, WAKE_DEBOUNCE_MS } from '../src/voice-input/wakeListening.js';
import type { EngineConfigPatch } from '../src/protocol/engine.js';

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

function rig(over: { supported?: boolean; provision?: () => Promise<string> } = {}) {
  const s = {
    configs: [] as EngineConfigPatch[], statuses: [] as WakeStatus[], wakes: 0, diags: [] as string[],
    signedIn: true, busy: false, hasEngine: true, engineStarts: 0, engineOk: true, provisions: 0, now: 10_000,
  };
  const wake = new WakeListening({
    engine: () => (s.hasEngine ? { config: (patch) => { s.configs.push(patch); } } : null),
    ensureEngineStarted: async () => { s.engineStarts += 1; return s.engineOk; },
    supported: () => over.supported ?? true,
    provision: over.provision ?? (async () => { s.provisions += 1; return '/models/wake'; }),
    signedIn: () => s.signedIn,
    busy: () => s.busy,
    now: () => s.now,
    report: (state) => s.statuses.push(state),
    onWake: () => { s.wakes += 1; },
    diag: (message) => s.diags.push(message),
  });
  return { s, wake };
}

test('nothing listens until it is turned on', async () => {
  const { s, wake } = rig();
  wake.sync();
  await tick();
  assert.deepEqual(s.statuses, ['off']);
  assert.deepEqual(s.configs, []);
  assert.equal(s.provisions, 0, 'no download while off');
});

test('turning it on fetches the model, then listens and starts the engine, reporting each step once', async () => {
  const { s, wake } = rig();
  wake.sync();
  wake.setEnabled(true);
  assert.deepEqual(s.statuses, ['off', 'preparing']);
  await tick();
  assert.deepEqual(s.statuses, ['off', 'preparing', 'listening']);
  assert.deepEqual(s.configs, [{ wake_model_dir: '/models/wake', wake_listen: true }]);
  assert.equal(s.engineStarts, 1);
  wake.setEnabled(true); // the desktop sends it again with every new host
  wake.sync();
  assert.equal(s.configs.length, 1, 'idempotent');
  assert.equal(s.provisions, 1);
});

test('a build without the model says so and never touches the engine', async () => {
  const { s, wake } = rig({ supported: false });
  wake.setEnabled(true);
  await tick();
  assert.deepEqual(s.statuses, ['unsupported']);
  assert.deepEqual(s.configs, []);
  assert.equal(s.provisions, 0);
});

test('signed out it does not listen; signing in starts it and signing out stops it at once', async () => {
  const { s, wake } = rig();
  s.signedIn = false;
  wake.setEnabled(true);
  await tick();
  assert.deepEqual(s.configs, []);
  assert.equal(s.statuses.at(-1), 'off');
  s.signedIn = true;
  wake.sync();
  assert.equal(s.statuses.at(-1), 'listening');
  s.signedIn = false;
  wake.sync();
  assert.deepEqual(s.configs.at(-1), { wake_listen: false });
  assert.equal(s.statuses.at(-1), 'off');
});

test('turning it off stops listening, and a late wake is not believed', async () => {
  const { s, wake } = rig();
  wake.setEnabled(true);
  await tick();
  wake.setEnabled(false);
  assert.deepEqual(s.configs.at(-1), { wake_listen: false });
  wake.heard();
  assert.equal(s.wakes, 0);
});

test('a wake is believed only when no call or key press has the microphone', async () => {
  // Wrong outcome: Exec saying "exec" in its own reply starting a second call.
  const { s, wake } = rig();
  wake.setEnabled(true);
  await tick();
  wake.heard();
  assert.equal(s.wakes, 1);
  s.busy = true;
  wake.heard();
  assert.equal(s.wakes, 1);
  s.busy = false;
  s.signedIn = false;
  wake.heard();
  assert.equal(s.wakes, 1, 'signed out');
});

test('burst wakes within the host cooldown window do not double-start before busy updates', async () => {
  const { s, wake } = rig();
  wake.setEnabled(true);
  await tick();
  wake.heard(0.95);
  s.now += 250;
  wake.heard(0.96);
  assert.equal(s.wakes, 1);
  assert.match(s.diags.at(-1) ?? '', /ignored, cooldown/);
  s.now += WAKE_DEBOUNCE_MS;
  wake.heard(0.94);
  assert.equal(s.wakes, 2);
});

test('a stale provision rejection after turning wake off does not mark a later enable broken', async () => {
  let firstReject!: (err: Error) => void;
  let calls = 0;
  const { s, wake } = rig({
    provision: () => {
      calls += 1;
      if (calls === 1) {
        const { promise, reject } = deferred<string>();
        firstReject = reject;
        return promise;
      }
      return Promise.resolve('/models/wake');
    },
  });
  wake.setEnabled(true);
  wake.setEnabled(false);
  wake.setEnabled(true);
  firstReject(new Error('stale failure'));
  await tick();
  assert.equal(s.statuses.at(-1), 'listening');
});

test('every wake is logged with its score and what became of it', async () => {
  const { s, wake } = rig();
  wake.setEnabled(true);
  await tick();
  wake.heard(0.97);
  s.busy = true;
  wake.heard(0.91);
  wake.heard();
  assert.deepEqual(s.diags.slice(-3), [
    'wake phrase heard (score 0.97): accepted',
    'wake phrase heard (score 0.91): ignored, busy',
    'wake phrase heard (score unknown): ignored, busy',
  ]);
});

test('a model that cannot be fetched is reported, and turning it on again retries', async () => {
  let attempts = 0;
  const { s, wake } = rig({
    provision: async () => { attempts += 1; if (attempts === 1) throw new Error('offline'); return '/models/wake'; },
  });
  wake.setEnabled(true);
  await tick();
  assert.equal(s.statuses.at(-1), 'unavailable');
  assert.deepEqual(s.configs, []);
  assert.match(s.diags[0] ?? '', /offline/);
  wake.setEnabled(true);
  await tick();
  assert.equal(s.statuses.at(-1), 'listening');
});

test('an engine that will not start, or models it cannot run, are reported instead of pretending', async () => {
  const { s, wake } = rig();
  s.engineOk = false;
  wake.setEnabled(true);
  await tick();
  assert.equal(s.statuses.at(-1), 'unavailable');
  assert.deepEqual(s.configs.at(-1), { wake_listen: false });
  s.engineOk = true;
  wake.setEnabled(true);
  await tick();
  assert.equal(s.statuses.at(-1), 'listening');
  wake.failed('the models could not run');
  assert.equal(s.statuses.at(-1), 'unavailable');
  assert.deepEqual(s.configs.at(-1), { wake_listen: false });
});

test('it waits for the engine to exist, then applies', async () => {
  const { s, wake } = rig();
  s.hasEngine = false;
  wake.setEnabled(true);
  await tick();
  assert.deepEqual(s.configs, []);
  assert.equal(s.statuses.at(-1), 'preparing');
  s.hasEngine = true;
  wake.sync();
  assert.equal(s.statuses.at(-1), 'listening');
  assert.equal(s.configs.length, 1);
});

test('set_wake_listening parses only a boolean and reaches the wake policy', () => {
  assert.deepEqual(parseHostToVoiceInput({ t: 'set_wake_listening', enabled: true }), { t: 'set_wake_listening', enabled: true });
  for (const bad of [{ t: 'set_wake_listening' }, { t: 'set_wake_listening', enabled: 'yes' },
    { t: 'set_wake_listening', enabled: true, extra: 1 }]) {
    assert.equal(parseHostToVoiceInput(bad), null, JSON.stringify(bad));
  }
  const seen: boolean[] = [];
  const ops = { wake: { setEnabled: (on: boolean) => seen.push(on) } } as unknown as CommandPorts;
  dispatchVoiceCommand({} as VoiceHostState, {} as Runtime, { t: 'set_wake_listening', enabled: false }, ops);
  assert.deepEqual(seen, [false]);
});

test('sign-in and sign-out are announced at once, not after the old call has closed', async () => {
  const source = new PassThrough();
  const stdin = Object.getOwnPropertyDescriptor(process, 'stdin')!;
  Object.defineProperty(process, 'stdin', { configurable: true, value: source });
  const { promise: closing, resolve: release } = deferred<void>();
  const events: string[] = [];
  const dispatched: unknown[] = [];
  const accessToken = new VoxAccessTokenHolder(() => undefined);
  let liveRuntime: Runtime | null = null;
  try {
    const handle = attachHostInput({
      accessToken, getRuntime: () => liveRuntime, dispatch: (_r, msg) => dispatched.push(msg), shutdown: async () => undefined,
      fatal: (message) => assert.fail(message), diag: () => undefined,
      clearAuthentication: () => { events.push('retiring'); return closing; },
      onAuthChanged: () => events.push(`auth:${accessToken.generation()}`),
    });
    source.write('{"t":"set_wake_listening","enabled":true}\n');
    source.write('{"t":"ptt_start"}\n');
    source.write('{"t":"auth_session","access_token":"t","expires_at":4102444800,"generation":3}\n');
    source.write('{"t":"auth_cleared"}\n');
    await tick();
    assert.deepEqual(events, ['auth:3', 'auth:0', 'retiring']);
    liveRuntime = {} as Runtime;
    release();
    await tick();
    handle.ready(liveRuntime);
    assert.deepEqual(dispatched, [{ t: 'set_wake_listening', enabled: true }]);
  } finally {
    release();
    source.end();
    Object.defineProperty(process, 'stdin', stdin);
  }
});
