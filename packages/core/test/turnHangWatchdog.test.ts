/**
 * T0 hang silence (R1): a parent turn with zero vendor progress must still
 * reach exactly one terminal state via the host watchdog.
 *
 * Mirrors `test/fixtures/codex-spawn-agent-hang.json` (`silence.noProgressMs`
 * = 224_000): that silence alone stays below the idle timeout, so the turn
 * stays open; only past `HARNESS_TURN_IDLE_TIMEOUT_MS` (or past
 * `HARNESS_TURN_CEILING_MS` for user-paced waits) does `sweepTurnWatchdog`
 * synthesize the single `failed` terminal. A late vendor terminal afterwards
 * is a no-op (single terminal state invariant).
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  HARNESS_TURN_CEILING_MS,
  HARNESS_TURN_IDLE_TIMEOUT_MS,
} from '../src/harness-host/deadlines.js';
import { HarnessHost, type HostTransport } from '../src/harness-host/host.js';
import type { HarnessHostToHost } from '../src/harness-host/protocol.js';
import {
  openSession,
  send,
  SilentAdapter,
  turnEvents,
  type Harness,
} from './support/harnessTurnFixture.js';

/** Fixture `silence.noProgressMs`: 3m44s of no progress after spawnAgent. */
const T0_SILENCE_MS = 224_000;
const T0 = 1_700_000_000_000;

function hangHarness(): { harness: Harness; advance: (ms: number) => number } {
  const frames: HarnessHostToHost[] = [];
  let now = T0;
  const adapter = new SilentAdapter();
  const transport: HostTransport = {
    send: (frame) => { frames.push(frame); },
    log: () => {},
  };
  const host = new HarnessHost({
    hostVersion: 'harness-host/test',
    adapters: [adapter],
    transport,
    now: () => now,
  });
  return {
    harness: { host, adapter, frames },
    advance: (ms: number) => { now += ms; return now; },
  };
}

function terminals(harness: Harness): ReturnType<typeof turnEvents> {
  return turnEvents(harness);
}

test('T0 silence settles to one failed terminal only past the idle timeout', async () => {
  const { harness, advance } = hangHarness();
  await openSession(harness);
  await send(harness, 'turn-1');

  // The fixture silence (224s) is vendor quiet but stays open: no settlement.
  advance(T0_SILENCE_MS);
  assert.equal(harness.host.sweepTurnWatchdog(), 0);
  assert.equal(terminals(harness).length, 0);

  // Past lastProgressAt + idle timeout the watchdog owns the terminal.
  advance(HARNESS_TURN_IDLE_TIMEOUT_MS - T0_SILENCE_MS + 1);
  assert.equal(harness.host.sweepTurnWatchdog(), 1);
  const settled = terminals(harness);
  assert.equal(settled.length, 1, JSON.stringify(settled));
  assert.equal(settled[0]?.event.status, 'failed');
  assert.equal(settled[0]?.execTurnId, 'turn-1');

  // Exactly-once latch: a second sweep settles nothing further.
  assert.equal(harness.host.sweepTurnWatchdog(), 0);
  assert.equal(terminals(harness).length, 1);
});

test('a user-paced wait never outlasts the hard ceiling', async () => {
  const { harness, advance } = hangHarness();
  await openSession(harness);
  await send(harness, 'turn-1');
  harness.host.emit('conversation-1', 'approval-1', {
    kind: 'approval_request',
    nativeRequestId: 'approval-1',
    title: 'Continue?',
    summary: 'The coding agent needs a decision.',
    options: [],
  });

  // Idle expiry is suspended while waiting for the user.
  advance(HARNESS_TURN_IDLE_TIMEOUT_MS + 1);
  assert.equal(harness.host.sweepTurnWatchdog(), 0);
  assert.equal(terminals(harness).length, 0);

  // The ceiling still bounds abandoned work.
  advance(HARNESS_TURN_CEILING_MS - HARNESS_TURN_IDLE_TIMEOUT_MS);
  assert.equal(harness.host.sweepTurnWatchdog(), 1);
  const settled = terminals(harness);
  assert.equal(settled.length, 1, JSON.stringify(settled));
  assert.equal(settled[0]?.event.status, 'failed');
});

test('a late vendor terminal after watchdog settlement is a no-op', async () => {
  const { harness, advance } = hangHarness();
  await openSession(harness);
  await send(harness, 'turn-1');

  advance(HARNESS_TURN_IDLE_TIMEOUT_MS + 1);
  assert.equal(harness.host.sweepTurnWatchdog(), 1);

  harness.host.emit('conversation-1', 'late-native-terminal', {
    kind: 'turn',
    nativeTurnId: 'native-1',
    status: 'completed',
  });
  harness.host.emit('conversation-1', 'late-native-terminal-dup', {
    kind: 'turn',
    nativeTurnId: 'native-1',
    status: 'completed',
  });

  const settled = terminals(harness);
  assert.equal(settled.length, 1, 'the synthesized terminal owns the durable outcome');
  assert.equal(settled[0]?.event.status, 'failed');
  assert.equal(settled[0]?.execTurnId, 'turn-1');
  assert.equal(harness.host.sweepTurnWatchdog(), 0);
});
