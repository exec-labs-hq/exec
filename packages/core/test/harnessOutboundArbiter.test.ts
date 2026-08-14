import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { performance } from 'node:perf_hooks';
import test from 'node:test';

import {
  ControlAdmissionError,
  HarnessOutboundArbiter,
  MAX_CONTROL_FRAMES,
  RESERVED_URGENT_CONTROL_FRAMES,
  TransportClosedError,
  type WritableProtocolStream,
} from '../src/harness-host/outboundArbiter.js';

class ControlledStream extends EventEmitter implements WritableProtocolStream {
  readonly lines: string[] = [];
  writable = true;
  block = false;

  write(line: string): boolean {
    this.lines.push(line);
    return !this.block;
  }

  release(): void {
    this.block = false;
    this.emit('drain');
  }
}

const event = (sessionId: string | null, sequence: number, value: string) =>
  JSON.stringify({ sessionId, sequence, value });

test('control traffic overtakes queued data after the current physical write', async () => {
  const stream = new ControlledStream();
  stream.block = true;
  const arbiter = new HarnessOutboundArbiter(stream);

  const first = arbiter.sendDurable('a', (sequence) => event('a', sequence, 'a1'));
  const second = arbiter.sendDurable('b', (sequence) => event('b', sequence, 'b1'));
  const control = arbiter.sendControl('{"control":"interrupt"}');

  assert.equal(stream.lines.length, 1, 'only one physical write may be in flight');
  stream.release();
  await Promise.all([first, second, control]);

  assert.deepEqual(stream.lines.map((line) => JSON.parse(line)), [
    { sessionId: 'a', sequence: 1, value: 'a1' },
    { control: 'interrupt' },
    { sessionId: 'b', sequence: 1, value: 'b1' },
  ]);
});

test('durable admission is bounded to one pending frame per session', async () => {
  const stream = new ControlledStream();
  stream.block = true;
  const arbiter = new HarnessOutboundArbiter(stream);

  const first = arbiter.sendDurable('a', (sequence) => event('a', sequence, 'a1'));
  await assert.rejects(
    arbiter.sendDurable('a', (sequence) => event('a', sequence, 'a2')),
    /durable admission slot is occupied/,
  );
  stream.release();
  await first;
});

test('a durable event waits behind an in-flight coalesced event for the same session', async () => {
  const stream = new ControlledStream();
  stream.block = true;
  const arbiter = new HarnessOutboundArbiter(stream);

  arbiter.setCoalesced('a', 'phase', (sequence) => event('a', sequence, 'working'));
  const durable = arbiter.sendDurable('a', (sequence) => event('a', sequence, 'turn-started'));

  assert.equal(stream.lines.length, 1, 'the coalesced event owns the current physical write');
  stream.release();
  await durable;
  await arbiter.whenIdle();

  assert.deepEqual(stream.lines.map((line) => JSON.parse(line)), [
    { sessionId: 'a', sequence: 1, value: 'working' },
    { sessionId: 'a', sequence: 2, value: 'turn-started' },
  ]);
});

test('coalesced state keeps only the newest value and allocates sequence on admission', async () => {
  const stream = new ControlledStream();
  stream.block = true;
  const arbiter = new HarnessOutboundArbiter(stream);

  const durable = arbiter.sendDurable('a', (sequence) => event('a', sequence, 'durable'));
  arbiter.setCoalesced('a', 'phase', (sequence) => event('a', sequence, 'working'));
  arbiter.setCoalesced('a', 'phase', (sequence) => event('a', sequence, 'idle'));
  assert.equal(arbiter.pendingCoalesced, 1);

  stream.release();
  await durable;
  await arbiter.whenIdle();

  assert.deepEqual(stream.lines.map((line) => JSON.parse(line)), [
    { sessionId: 'a', sequence: 1, value: 'durable' },
    { sessionId: 'a', sequence: 2, value: 'idle' },
  ]);
});

test('coalesced state enforces the four session keys and one host inventory key', async () => {
  const stream = new ControlledStream();
  stream.block = true;
  const arbiter = new HarnessOutboundArbiter(stream);

  const current = arbiter.sendDurable('a', (sequence) => event('a', sequence, 'current'));
  for (const key of ['phase', 'commands', 'models', 'usage'] as const) {
    arbiter.setCoalesced('a', key, (sequence) => event('a', sequence, key));
  }
  arbiter.setCoalesced(null, 'inventory', (sequence) => event(null, sequence, 'inventory'));
  assert.equal(arbiter.pendingCoalesced, 5);
  assert.throws(
    () => arbiter.setCoalesced('a', 'inventory', (sequence) => event('a', sequence, 'invalid')),
    /host scope/,
  );
  assert.throws(
    () => arbiter.setCoalesced(null, 'phase', (sequence) => event(null, sequence, 'invalid')),
    /session scope/,
  );

  arbiter.forgetSession('a');
  assert.equal(arbiter.pendingCoalesced, 1, 'forget must remove every session-owned state slot');
  stream.release();
  await current;
});

test('ordinary control pressure preserves urgent response capacity without closing the host', async () => {
  const stream = new ControlledStream();
  stream.block = true;
  const arbiter = new HarnessOutboundArbiter(stream);
  const ordinary = Array.from(
    { length: MAX_CONTROL_FRAMES - RESERVED_URGENT_CONTROL_FRAMES },
    (_, index) => arbiter.sendControl(`{"ordinary":${index}}`),
  );

  await assert.rejects(
    arbiter.sendControl('{"ordinary":"overflow"}'),
    ControlAdmissionError,
  );
  const urgent = Array.from(
    { length: RESERVED_URGENT_CONTROL_FRAMES },
    (_, index) => arbiter.sendControl(`{"urgent":${index}}`, 'urgent'),
  );

  stream.release();
  await Promise.all([...ordinary, ...urgent]);
  await arbiter.sendControl('{"ordinary":"after-pressure"}');
});

test('transient hints drop while capacity is occupied and consume no sequence', async () => {
  const stream = new ControlledStream();
  stream.block = true;
  const arbiter = new HarnessOutboundArbiter(stream);

  const durable = arbiter.sendDurable('a', (sequence) => event('a', sequence, 'durable'));
  assert.equal(
    arbiter.trySendTransient('a', (sequence) => event('a', sequence, 'delta')),
    false,
  );
  stream.release();
  await durable;
  await arbiter.sendDurable('a', (sequence) => event('a', sequence, 'completed'));

  assert.deepEqual(stream.lines.map((line) => JSON.parse(line).sequence), [1, 2]);
});

test('closing rejects all pending producers with a typed stop signal', async () => {
  const stream = new ControlledStream();
  stream.block = true;
  const arbiter = new HarnessOutboundArbiter(stream);

  const inFlight = arbiter.sendDurable('a', (sequence) => event('a', sequence, 'a1'));
  const pending = arbiter.sendDurable('b', (sequence) => event('b', sequence, 'b1'));
  arbiter.close();

  await assert.rejects(pending, TransportClosedError);
  stream.release();
  await assert.rejects(inFlight, TransportClosedError);
  await assert.rejects(
    arbiter.sendDurable('c', (sequence) => event('c', sequence, 'c1')),
    TransportClosedError,
  );
});

test('forgetting one session rejects only that producer with a quarantine stop signal', async () => {
  const stream = new ControlledStream();
  stream.block = true;
  const arbiter = new HarnessOutboundArbiter(stream);

  const current = arbiter.sendDurable('current', (sequence) => event('current', sequence, 'one'));
  const quarantined = arbiter.sendDurable('bad', (sequence) => event('bad', sequence, 'never'));
  const healthy = arbiter.sendDurable('good', (sequence) => event('good', sequence, 'kept'));
  arbiter.forgetSession('bad');

  await assert.rejects(
    quarantined,
    (error: unknown) => error instanceof TransportClosedError && error.code === 'session_quarantined',
  );
  stream.release();
  await Promise.all([current, healthy]);
  assert.deepEqual(stream.lines.map((line) => JSON.parse(line).sessionId), ['current', 'good']);
});

test('eight busy sessions advance fairly without one session monopolising the pipe', async () => {
  const stream = new ControlledStream();
  const arbiter = new HarnessOutboundArbiter(stream);
  const sessions = Array.from({ length: 8 }, (_, index) => `session-${index}`);

  await Promise.all(sessions.map(async (sessionId) => {
    for (let mutation = 0; mutation < 12; mutation += 1) {
      await arbiter.sendDurable(sessionId, (sequence) => event(sessionId, sequence, `${mutation}`));
    }
  }));

  const rows = stream.lines.map((line) => JSON.parse(line) as { sessionId: string; sequence: number });
  assert.equal(rows.length, 96);
  for (const sessionId of sessions) {
    assert.deepEqual(
      rows.filter((row) => row.sessionId === sessionId).map((row) => row.sequence),
      Array.from({ length: 12 }, (_, index) => index + 1),
    );
  }
  for (let index = 0; index < sessions.length; index += 1) {
    assert.equal(rows[index]?.sessionId, sessions[index]);
  }
});

test('eight busy sessions stay within the calibrated admission budget', async () => {
  const stream = new ControlledStream();
  const arbiter = new HarnessOutboundArbiter(stream);
  const latencies: number[] = [];
  const sessions = Array.from({ length: 8 }, (_, index) => `busy-${index}`);

  await Promise.all(sessions.map(async (sessionId) => {
    for (let mutation = 0; mutation < 12; mutation += 1) {
      const admittedAt = performance.now();
      await arbiter.sendDurable(sessionId, (sequence) => event(sessionId, sequence, `${mutation}`));
      latencies.push(performance.now() - admittedAt);
    }
  }));

  latencies.sort((left, right) => left - right);
  const p99 = latencies[Math.ceil(latencies.length * 0.99) - 1] ?? Number.POSITIVE_INFINITY;
  assert.ok(p99 <= 150, `admission p99 ${p99.toFixed(2)}ms exceeded 150ms`);
});
