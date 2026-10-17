import assert from 'node:assert/strict';
import test from 'node:test';

import { HarnessHost } from '../src/harness-host/host.js';
import type { HarnessHostToHost } from '../src/harness-host/protocol.js';
import { close, openSession, send, SilentAdapter, turnEvents, type Harness } from './support/harnessTurnFixture.js';

test('close retains its synthesized terminal until durable delivery completes', async () => {
  const frames: HarnessHostToHost[] = [];
  let forgotten = false;
  let releaseTerminal: (() => void) | null = null;
  const adapter = new SilentAdapter();
  const host = new HarnessHost({
    hostVersion: 'harness-host/test',
    adapters: [adapter],
    transport: {
      send: (frame) => { frames.push(frame); },
      sendEvent: (_deliveryClass, _sessionId, _coalescedKey, createLine) => new Promise((resolve, reject) => {
        releaseTerminal = () => {
          if (forgotten) {
            reject(new Error('session was retired before terminal delivery'));
            return;
          }
          frames.push(JSON.parse(createLine(1)) as HarnessHostToHost);
          resolve(true);
        };
      }),
      forgetSession: () => { forgotten = true; },
      log: () => {},
    },
  });
  const harness: Harness = { host, adapter, frames };
  await openSession(harness);
  forgotten = false;
  await send(harness, 'turn-1');

  let closed = false;
  const closing = close(harness).then(() => { closed = true; });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(closed, false, 'the session cannot retire while its terminal is only queued');
  assert.ok(releaseTerminal, 'the synthesized terminal must be waiting for durable delivery');
  (releaseTerminal as (() => void) | null)?.();
  await closing;

  const terminals = turnEvents(harness);
  assert.equal(terminals.length, 1, JSON.stringify(frames));
  assert.equal(terminals[0]?.event.status, 'interrupted');
});

test('a terminal retains a bounded lane slot behind a durable adapter backlog', async () => {
  const frames: HarnessHostToHost[] = [];
  const releases: Array<() => void> = [];
  const adapter = new SilentAdapter();
  const host = new HarnessHost({
    hostVersion: 'harness-host/test',
    adapters: [adapter],
    transport: {
      send: (frame) => { frames.push(frame); },
      sendEvent: (_deliveryClass, _sessionId, _coalescedKey, createLine) => new Promise((resolve) => {
        releases.push(() => {
          frames.push(JSON.parse(createLine(1)) as HarnessHostToHost);
          resolve(true);
        });
      }),
      log: () => {},
    },
  });
  const harness: Harness = { host, adapter, frames };
  await openSession(harness);
  await send(harness, 'turn-1');

  for (let index = 0; index < 256; index += 1) {
    host.emit('conversation-1', `activity-${index}`, {
      kind: 'activity', itemId: `activity-${index}`, label: 'Queued work', status: 'started',
    });
  }
  const closing = close(harness);
  for (let index = 0; index < 257; index += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    const release = releases.shift();
    assert.ok(release, `durable queue entry ${index} must be retained`);
    release();
  }
  await closing;

  const terminals = turnEvents(harness).filter((turn) => turn.event.status !== 'started');
  assert.equal(terminals.length, 1, 'the terminal must survive a full ordinary durable backlog');
  assert.equal(terminals[0]?.event.status, 'interrupted');
});

test('a refused native terminal is retried as one failed host settlement', async () => {
  const frames: HarnessHostToHost[] = [];
  const adapter = new SilentAdapter();
  const host = new HarnessHost({
    hostVersion: 'harness-host/test',
    adapters: [adapter],
    transport: {
      send: (frame) => { frames.push(frame); },
      sendEvent: (_deliveryClass, _sessionId, _coalescedKey, createLine) => {
        const frame = JSON.parse(createLine(1)) as HarnessHostToHost;
        if (frame.t === 'event' && frame.envelope.event.kind === 'turn'
          && frame.envelope.event.status === 'completed') {
          return Promise.resolve(false);
        }
        frames.push(frame);
        return Promise.resolve(true);
      },
      log: () => {},
    },
  });
  const harness: Harness = { host, adapter, frames };
  await openSession(harness);
  await send(harness, 'turn-1');

  host.emit('conversation-1', 'native-terminal', {
    kind: 'turn', nativeTurnId: 'native-1', status: 'completed',
  });
  await new Promise((resolve) => setImmediate(resolve));

  const terminals = turnEvents(harness).filter((turn) => turn.event.status !== 'started');
  assert.equal(terminals.length, 1, JSON.stringify(frames));
  assert.equal(terminals[0]?.event.status, 'failed');
  assert.equal(terminals[0]?.execTurnId, 'turn-1');
});

function watchdogHarness(): Harness {
  const frames: HarnessHostToHost[] = [];
  const adapter = new SilentAdapter();
  const host = new HarnessHost({
    hostVersion: 'harness-host/test',
    adapters: [adapter],
    transport: { send: (frame) => { frames.push(frame); }, log: () => {} },
    now: () => 1_700_000_000_000,
    turnWatchdogPolicy: { idleTimeoutMs: 100, ceilingMs: 200 },
  });
  return { host, adapter, frames };
}

test('an unsupported vendor warning does not refresh the turn watchdog', async () => {
  const harness = watchdogHarness();
  await openSession(harness);
  await send(harness, 'turn-1');
  harness.host.eventSink()('conversation-1', {
    eventId: 'unsupported-update',
    bindingGeneration: 1,
    event: { kind: 'activity', itemId: 'runtime/unsupported-update', label: 'Unsupported vendor update', status: 'failed' },
    runtime: {
      type: 'runtime.warning', payload: { code: 'vendor.unknown_notification' },
      raw: { source: 'vendor_notification', method: 'experimental/update' },
    },
  });

  assert.equal(harness.host.sweepTurnWatchdog(1_700_000_000_100), 1);
  assert.equal(turnEvents(harness).at(-1)?.event.status, 'failed');
});

test('the watchdog fails a silent turn exactly once and rejects a later native terminal', async () => {
  const harness = watchdogHarness();
  await openSession(harness);
  await send(harness, 'turn-1');

  assert.equal(harness.host.sweepTurnWatchdog(1_700_000_000_100), 1);
  harness.host.emit('conversation-1', 'late-native-terminal', {
    kind: 'turn', nativeTurnId: 'native-1', status: 'completed',
  });

  const terminals = turnEvents(harness);
  assert.equal(terminals.length, 1, 'the synthesized terminal owns the durable outcome');
  assert.equal(terminals[0]?.event.status, 'failed');
  assert.equal(terminals[0]?.execTurnId, 'turn-1');
});

test('an explicit user decision pauses only the watchdog idle bound', async () => {
  const harness = watchdogHarness();
  await openSession(harness);
  await send(harness, 'turn-1');
  harness.host.emit('conversation-1', 'approval-1', {
    kind: 'approval_request', nativeRequestId: 'approval-1', title: 'Continue?',
    summary: 'The coding agent needs a decision.', options: [],
  });

  assert.equal(harness.host.sweepTurnWatchdog(1_700_000_000_150), 0, 'a user-paced request is not vendor silence');
  assert.equal(harness.host.sweepTurnWatchdog(1_700_000_000_200), 1, 'the hard ceiling still bounds abandoned work');
  assert.equal(turnEvents(harness)[0]?.event.status, 'failed');
});
