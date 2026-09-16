import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appendTerminalSlot,
  TerminalSessionOwner,
  type TerminalRuntime,
} from '../ui/features/terminal/runtime/session-owner/public.js';

interface StartCall {
  generation: number;
  threadId: string;
  cwd: string;
  wireId: string;
  onData: (data: Uint8Array) => void;
  onExit: () => void;
}

const TEST_CWD = '/repo';

function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => { resolve = next; });
  return { promise, resolve };
}

class FakeTerminalRuntime implements TerminalRuntime {
  readonly starts: StartCall[] = [];
  readonly closes: string[] = [];
  nextClose = deferred<void>();
  readonly closeStarted = deferred<void>();

  async start(call: StartCall): Promise<void> {
    this.starts.push(call);
  }

  close(wireId: string): Promise<void> {
    this.closes.push(wireId);
    this.closeStarted.resolve();
    return this.nextClose.promise;
  }
}

test('same slot id in different threads never shares a terminal session', () => {
  const runtime = new FakeTerminalRuntime();
  const owner = new TerminalSessionOwner(runtime, () => 'pty:test');

  const first = owner.retain('thread-a', 'slot-1', TEST_CWD);
  const second = owner.retain('thread-b', 'slot-1', TEST_CWD);

  assert.notStrictEqual(first, second);
  assert.equal(first.threadId, 'thread-a');
  assert.equal(second.threadId, 'thread-b');
});

test('retaining a collapsed terminal never starts a shell', async () => {
  const runtime = new FakeTerminalRuntime();
  const owner = new TerminalSessionOwner(runtime, () => 'pty:test');

  owner.retain('thread-a', 'slot-1', TEST_CWD);
  await Promise.resolve();

  assert.equal(runtime.starts.length, 0);
});

test('reveal while closing starts a fresh generation after the old close settles', async () => {
  const runtime = new FakeTerminalRuntime();
  let nextId = 0;
  const owner = new TerminalSessionOwner(runtime, () => `pty:test-${++nextId}`);

  owner.retain('thread-a', 'slot-1', TEST_CWD);
  await owner.reveal('thread-a', 'slot-1', TEST_CWD);
  owner.release('thread-a', 'slot-1');
  await runtime.closeStarted.promise;
  assert.deepEqual(runtime.closes, ['pty:test-1']);

  owner.retain('thread-a', 'slot-1', TEST_CWD);
  void owner.reveal('thread-a', 'slot-1', TEST_CWD);
  assert.equal(runtime.starts.length, 1, 'the next start waits for close');

  runtime.nextClose.resolve();
  await owner.whenSettled('thread-a', 'slot-1');

  assert.equal(runtime.starts.length, 2);
  assert.equal(runtime.starts[1]?.generation, 2);
  assert.equal(runtime.starts[1]?.wireId, 'pty:test-2');
  assert.equal(owner.snapshot('thread-a', 'slot-1')?.state, 'live');
});

test('the old close event cannot cancel a re-acquired terminal', async () => {
  const runtime = new FakeTerminalRuntime();
  let nextId = 0;
  const owner = new TerminalSessionOwner(runtime, () => `pty:test-${++nextId}`);

  owner.retain('thread-a', 'slot-1', TEST_CWD);
  await owner.reveal('thread-a', 'slot-1', TEST_CWD);
  const first = runtime.starts[0]!;
  owner.release('thread-a', 'slot-1');
  await runtime.closeStarted.promise;
  owner.retain('thread-a', 'slot-1', TEST_CWD);
  void owner.reveal('thread-a', 'slot-1', TEST_CWD);

  first.onExit();
  runtime.nextClose.resolve();
  await owner.whenSettled('thread-a', 'slot-1');

  assert.equal(runtime.starts.length, 2);
  assert.equal(owner.snapshot('thread-a', 'slot-1')?.state, 'live');
});

test('stale PTY callbacks cannot mutate a newer generation', async () => {
  const runtime = new FakeTerminalRuntime();
  let nextId = 0;
  const owner = new TerminalSessionOwner(runtime, () => `pty:test-${++nextId}`);

  owner.retain('thread-a', 'slot-1', TEST_CWD);
  await owner.reveal('thread-a', 'slot-1', TEST_CWD);
  const first = runtime.starts[0]!;
  owner.release('thread-a', 'slot-1');
  await runtime.closeStarted.promise;
  owner.retain('thread-a', 'slot-1', TEST_CWD);
  void owner.reveal('thread-a', 'slot-1', TEST_CWD);
  runtime.nextClose.resolve();
  await owner.whenSettled('thread-a', 'slot-1');

  first.onExit();
  first.onData(new Uint8Array([1, 2, 3]));

  assert.equal(owner.snapshot('thread-a', 'slot-1')?.state, 'live');
  assert.equal(owner.staleCallbackCount, 2);
});

test('a worktree may own more terminal sessions than the former product cap', async () => {
  const runtime = new FakeTerminalRuntime();
  let nextId = 0;
  const owner = new TerminalSessionOwner(runtime, () => `pty:test-${++nextId}`);
  const slotIds = Array.from({ length: 6 }, (_, index) => `slot-${index + 1}`);

  for (const slotId of slotIds) owner.retain('thread-a', slotId, TEST_CWD);
  await Promise.all(slotIds.map((slotId) => owner.reveal('thread-a', slotId, TEST_CWD)));

  assert.equal(runtime.starts.length, slotIds.length);
  assert.deepEqual(
    slotIds.map((slotId) => owner.snapshot('thread-a', slotId)?.state),
    Array<string>(slotIds.length).fill('live'),
  );
});

test('new terminal remains available after the former five-pane product limit', () => {
  let slots = [{ id: 'slot-1', title: 1, cwd: TEST_CWD }];
  for (let index = 2; index <= 7; index += 1) slots = appendTerminalSlot(slots, `slot-${index}`, TEST_CWD);

  assert.equal(slots.length, 7);
  assert.deepEqual(slots.at(-1), { id: 'slot-7', title: 7, cwd: TEST_CWD });
});

test('a terminal slot retains the directory it was opened from', async () => {
  const runtime = new FakeTerminalRuntime();
  const owner = new TerminalSessionOwner(runtime, () => 'pty:test');

  owner.retain('thread-a', 'slot-1', '/repo/src');
  await owner.reveal('thread-a', 'slot-1', '/repo/src');

  assert.equal(runtime.starts[0]?.cwd, '/repo/src');
});
