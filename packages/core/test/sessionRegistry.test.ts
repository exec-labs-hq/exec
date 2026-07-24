import assert from 'node:assert/strict';
import test from 'node:test';
import type { Snapshot } from '../src/protocol/client.js';
import { SessionRegistry, type OpenSessionInput } from '../src/sidecar/sessionRegistry.js';

class FakeSession {
  active = 0;
  maxActive = 0;
  stopped = false;
  readonly turns: string[] = [];
  constructor(readonly input: OpenSessionInput, private readonly global: { active: number; max: number }) {}
  async start(): Promise<void> {}
  async stop(): Promise<void> { this.stopped = true; }
  snapshot(): Snapshot { throw new Error('not used'); }
  subscribe(): () => void { return () => {}; }
  async runTurn(text: string): Promise<void> { return this.handleLiveUtterance(text); }
  async handleLiveUtterance(text: string): Promise<void> {
    this.active += 1;
    this.global.active += 1;
    this.maxActive = Math.max(this.maxActive, this.active);
    this.global.max = Math.max(this.global.max, this.global.active);
    await new Promise((resolve) => setTimeout(resolve, 15));
    this.turns.push(text);
    this.active -= 1;
    this.global.active -= 1;
  }
  async interrupt(): Promise<void> {}
  respondPermission(): void {}
  get busy(): boolean { return this.active > 0; }
}

test('registry opens, focuses, and closes independent sessions', async () => {
  const global = { active: 0, max: 0 };
  const focused: Array<string | null> = [];
  const registry = new SessionRegistry(
    (input) => new FakeSession(input, global),
    10,
    () => {},
    (session) => focused.push(session?.input.sessionId ?? null),
  );
  const a = await registry.open({ sessionId: 'a', cwd: '/tmp/a' });
  await registry.open({ sessionId: 'b', cwd: '/tmp/b' });
  registry.focus('b');
  assert.equal(registry.focused()?.input.cwd, '/tmp/b');
  await registry.close('b');
  assert.deepEqual(focused, ['b', null]);
  assert.equal(registry.get('b'), null);
  assert.equal(a.stopped, false);
});

test('focus switch does not cancel an already-running turn', async () => {
  const global = { active: 0, max: 0 };
  const released: string[] = [];
  const registry = new SessionRegistry(
    (input) => new FakeSession(input, global),
    10,
    () => {},
    () => {},
    (outgoing) => { if (outgoing) released.push(outgoing.input.sessionId); },
  );
  const a = await registry.open({ sessionId: 'a', cwd: '/tmp/a' });
  await registry.open({ sessionId: 'b', cwd: '/tmp/b' });
  registry.focus('a');
  const turn = registry.enqueueTurn(a, 'keeps running');
  registry.focus('b');
  await turn;

  assert.deepEqual(a.turns, ['keeps running']);
  assert.deepEqual(released, ['a']);
});

test('registry bounds global turns and serializes each session', async () => {
  const global = { active: 0, max: 0 };
  const queueEvents: Array<[string, boolean]> = [];
  const registry = new SessionRegistry(
    (input) => new FakeSession(input, global),
    2,
    (id, queued) => queueEvents.push([id, queued]),
  );
  const a = await registry.open({ sessionId: 'a', cwd: '/tmp/a' });
  const b = await registry.open({ sessionId: 'b', cwd: '/tmp/b' });
  const c = await registry.open({ sessionId: 'c', cwd: '/tmp/c' });
  await Promise.all([
    registry.enqueueTurn(a, 'a1'),
    registry.enqueueTurn(a, 'a2'),
    registry.enqueueTurn(b, 'b1'),
    registry.enqueueTurn(c, 'c1'),
  ]);
  assert.equal(global.max, 2);
  assert.equal(a.maxActive, 1);
  assert.deepEqual(a.turns, ['a1', 'a2']);
  assert.ok(queueEvents.some(([id, queued]) => id === 'c' && queued));
  assert.ok(queueEvents.some(([id, queued]) => id === 'c' && !queued));
});
