/**
 * Visible assistant text survives a busy pipe.
 *
 * The outbound arbiter serves transient frames last and refuses them whenever
 * anything else is queued, and those refusals used to be discarded. A person
 * watching a turn saw text appear in jumps, or not at all, and only the stored
 * message at the end told the truth.
 *
 * The lane holds a refused fragment and merges it with what follows, so a busy
 * pipe delays text rather than losing it. It never blocks a producer: control
 * frames, approvals, and interrupts share the same pipe.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import type { AdapterEvent } from '../src/harness-host/adapter.js';
import {
  HarnessTextLane,
  MAX_PENDING_TEXT_BYTES,
  MAX_PENDING_TEXT_SEGMENTS,
} from '../src/harness-host/textLane.js';

const SESSION = 'conversation-1';

function delta(
  itemId: string,
  text: string,
  overrides: Partial<Omit<AdapterEvent, 'event'>> = {},
): AdapterEvent {
  return {
    eventId: `${itemId}:${text}`,
    bindingGeneration: 1,
    execTurnId: 'exec-turn-1',
    ...overrides,
    event: { kind: 'message_delta', itemId, text },
  };
}

/**
 * A pipe that can be held busy, exactly like the real arbiter under load.
 *
 * `written` records only what physically reached the wire, so a test cannot
 * mistake an offered frame for a delivered one.
 */
class BusyPipe {
  readonly written: Array<{ itemId: string; text: string; eventId: string }> = [];
  private busy = false;
  private waiters: Array<() => void> = [];

  tryEmit = (_sessionId: string | null, event: AdapterEvent): boolean => {
    if (this.busy) return false;
    const payload = event.event;
    if (payload.kind !== 'message_delta') return true;
    this.written.push({ itemId: payload.itemId, text: payload.text, eventId: event.eventId });
    return true;
  };

  whenIdle = (): Promise<void> => {
    if (!this.busy) return Promise.resolve();
    return new Promise((resolve) => this.waiters.push(resolve));
  };

  hold(): void {
    this.busy = true;
  }

  release(): void {
    this.busy = false;
    for (const resolve of this.waiters.splice(0)) resolve();
  }

  get text(): string {
    return this.written.map((entry) => entry.text).join('');
  }
}

/** Let every queued flush run to completion. */
async function settle(): Promise<void> {
  for (let index = 0; index < 8; index += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

test('text refused by a busy pipe is delivered, in order, once the pipe frees up', async () => {
  const pipe = new BusyPipe();
  const lane = new HarnessTextLane(pipe);

  lane.deliver(SESSION, delta('m1', 'Hello'));
  pipe.hold();
  lane.deliver(SESSION, delta('m1', ', '));
  lane.deliver(SESSION, delta('m1', 'world'));
  lane.deliver(SESSION, delta('m1', '!'));
  await settle();
  assert.equal(pipe.text, 'Hello', 'a busy pipe writes nothing, which is the whole problem');

  pipe.release();
  await settle();

  assert.equal(pipe.text, 'Hello, world!', 'nothing is lost and nothing is reordered');
  assert.equal(lane.pendingBytes(SESSION), 0, 'the buffer is released once it drains');
});

test('held fragments merge into one frame instead of one frame each', async () => {
  const pipe = new BusyPipe();
  const lane = new HarnessTextLane(pipe);

  pipe.hold();
  for (const fragment of ['a', 'b', 'c', 'd']) lane.deliver(SESSION, delta('m1', fragment));
  pipe.release();
  await settle();

  assert.equal(pipe.text, 'abcd');
  assert.equal(pipe.written.length, 1, 'coalescing is what keeps the lane cheap under load');
  assert.equal(pipe.written[0]?.eventId, 'm1:a', 'the merged frame keeps the earliest id');
});

test('text is never merged across messages, turns, or binding generations', async () => {
  const pipe = new BusyPipe();
  const lane = new HarnessTextLane(pipe);

  pipe.hold();
  lane.deliver(SESSION, delta('m1', 'one'));
  lane.deliver(SESSION, delta('m2', 'two'));
  lane.deliver(SESSION, delta('m2', ' more'));
  lane.deliver(SESSION, delta('m2', 'next turn', { execTurnId: 'exec-turn-2' }));
  lane.deliver(SESSION, delta('m2', 'next generation', { bindingGeneration: 2 }));
  pipe.release();
  await settle();

  assert.deepEqual(
    pipe.written.map((entry) => [entry.itemId, entry.text]),
    [
      ['m1', 'one'],
      ['m2', 'two more'],
      ['m2', 'next turn'],
      ['m2', 'next generation'],
    ],
  );
});

test('a fragment that arrives while a flush is in flight still lands behind it', async () => {
  const pipe = new BusyPipe();
  const lane = new HarnessTextLane(pipe);

  pipe.hold();
  lane.deliver(SESSION, delta('m1', 'first'));
  pipe.release();
  lane.deliver(SESSION, delta('m1', 'second'));
  await settle();

  assert.equal(pipe.text, 'firstsecond');
});

test('an oversized buffer is abandoned wholesale, never delivered with a hole in it', async () => {
  const pipe = new BusyPipe();
  const overflows: Array<{ itemId: string; bytes: number }> = [];
  const lane = new HarnessTextLane(pipe, {
    overflowed: (_sessionId, itemId, bytes) => overflows.push({ itemId, bytes }),
  });

  pipe.hold();
  const chunk = 'x'.repeat(64 * 1024);
  for (let index = 0; index <= MAX_PENDING_TEXT_BYTES / chunk.length; index += 1) {
    lane.deliver(SESSION, delta('m1', chunk));
  }
  pipe.release();
  await settle();

  assert.equal(overflows.length, 1, 'the bound is announced, not crossed quietly');
  assert.ok(overflows[0]!.bytes > MAX_PENDING_TEXT_BYTES);
  assert.equal(pipe.text, '', 'partial text is worse than no text; the stored item repairs it');
  assert.equal(lane.pendingBytes(SESSION), 0, 'memory is released at the bound');

  // The rest of that message stays suppressed, so no fragment appears detached
  // from the text that should precede it.
  lane.deliver(SESSION, delta('m1', 'tail'));
  await settle();
  assert.equal(pipe.text, '');

  // The next message starts clean.
  lane.deliver(SESSION, delta('m2', 'fresh'));
  await settle();
  assert.equal(pipe.text, 'fresh');
});

test('a flood of separate messages is bounded by segment count as well as bytes', async () => {
  const pipe = new BusyPipe();
  const overflows: number[] = [];
  const lane = new HarnessTextLane(pipe, {
    overflowed: (_sessionId, _itemId, _bytes, segments) => overflows.push(segments),
  });

  pipe.hold();
  for (let index = 0; index <= MAX_PENDING_TEXT_SEGMENTS; index += 1) {
    lane.deliver(SESSION, delta(`m${index}`, 'x'));
  }
  pipe.release();
  await settle();

  assert.equal(overflows.length, 1);
  assert.ok(overflows[0]! > MAX_PENDING_TEXT_SEGMENTS);
});

test('a closed pipe stops the lane instead of spinning on it', async () => {
  let idleCalls = 0;
  const lane = new HarnessTextLane({
    tryEmit: () => false,
    whenIdle: async () => { idleCalls += 1; },
  });

  lane.deliver(SESSION, delta('m1', 'never lands'));
  await settle();

  assert.ok(idleCalls <= 2, 'a pipe that refuses while idle is done, not retried forever');
  assert.equal(lane.pendingBytes(SESSION), 0, 'nothing is retained for a dead session');
});

test('a forgotten session drops what it was holding', async () => {
  const pipe = new BusyPipe();
  const lane = new HarnessTextLane(pipe);

  pipe.hold();
  lane.deliver(SESSION, delta('m1', 'held'));
  assert.ok(lane.pendingBytes(SESSION) > 0);
  lane.forget(SESSION);
  pipe.release();
  await settle();

  assert.equal(pipe.text, '', 'a session that ended shows nothing more');
  assert.equal(lane.pendingBytes(SESSION), 0);
});

test('without an idle signal the lane stays best effort and never grows', async () => {
  // A V1 path or a test transport may not report idleness. Losing a fragment is
  // the pre-existing behaviour there; retaining one forever would not be.
  const lane = new HarnessTextLane({ tryEmit: () => false });
  lane.deliver(SESSION, delta('m1', 'dropped'));
  await settle();
  assert.equal(lane.pendingBytes(SESSION), 0);
});
