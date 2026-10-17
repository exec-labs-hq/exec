import assert from 'node:assert/strict';
import test from 'node:test';

import { close, interrupt, openSession, send, setup, turnEvents } from './support/harnessTurnFixture.js';

test('a turn still open when the session closes is settled as interrupted', async () => {
  const harness = setup();
  await openSession(harness);
  await send(harness, 'turn-1');

  await close(harness);

  const terminals = turnEvents(harness);
  assert.equal(terminals.length, 1, 'exactly one terminal turn must be emitted');
  assert.equal(terminals[0]?.event.status, 'interrupted');
  assert.equal(terminals[0]?.execTurnId, 'turn-1', 'the terminal must own the admitted turn');
});

test('a turn already settled by the adapter is not re-settled on close', async () => {
  const harness = setup();
  await openSession(harness);
  await send(harness, 'turn-1');
  harness.host.emit('conversation-1', 'turn-1:started', { kind: 'turn', nativeTurnId: 'native-1', status: 'started' });
  harness.host.emit('conversation-1', 'turn-1:completed', { kind: 'turn', nativeTurnId: 'native-1', status: 'completed' });

  await close(harness);

  const terminals = turnEvents(harness).filter((turn) => turn.event.status !== 'started');
  assert.equal(terminals.length, 1, 'the adapter terminal must not be duplicated by a synthesized one');
  assert.equal(terminals[0]?.event.status, 'completed');
});

test('a synthesized terminal carries the native turn id the adapter reported', async () => {
  const harness = setup();
  await openSession(harness);
  await send(harness, 'turn-1');
  harness.host.emit('conversation-1', 'turn-1:started', { kind: 'turn', nativeTurnId: 'native-xyz', status: 'started' });

  await close(harness);

  const terminal = turnEvents(harness).find((turn) => turn.event.status === 'interrupted');
  assert.ok(terminal, 'a terminal turn must be synthesized on close');
  assert.equal(terminal?.event.nativeTurnId, 'native-xyz');
});

test('closing an idle session emits no turn event', async () => {
  const harness = setup();
  await openSession(harness);

  await close(harness);

  assert.equal(turnEvents(harness).length, 0, 'a session with no active turn must not fabricate one');
});

test('a phase change never settles or synthesizes a turn', async () => {
  const harness = setup();
  await openSession(harness);
  await send(harness, 'turn-1');
  harness.host.emit('conversation-1', 'phase-idle', { kind: 'phase_changed', phase: 'idle' });

  assert.equal(turnEvents(harness).length, 0, 'phase must not drive settlement');

  await close(harness);
  const terminals = turnEvents(harness);
  assert.equal(terminals.length, 1);
  assert.equal(terminals[0]?.event.status, 'interrupted');
});

test('a turn left active settles even if adapter.close rejects', async () => {
  const harness = setup();
  harness.adapter.close = async () => {
    throw new Error('child process failed to terminate cleanly');
  };
  await openSession(harness);
  await send(harness, 'turn-1');

  await close(harness);

  const failureResponse = harness.frames.find(
    (frame) => frame.t === 'response' && frame.id === 'close-conversation-1',
  );
  assert.ok(failureResponse?.t === 'response' && !failureResponse.ok, 'close request must report the failure');
  const terminals = turnEvents(harness);
  assert.equal(terminals.length, 1, 'turn must still be settled');
  assert.equal(terminals[0]?.event.status, 'interrupted');
  assert.equal(terminals[0]?.execTurnId, 'turn-1');
});

test('an explicit interrupt settles a silent active turn as interrupted', async () => {
  const harness = setup();
  await openSession(harness);
  await send(harness, 'turn-1');

  await interrupt(harness);

  const terminals = turnEvents(harness);
  assert.equal(terminals.length, 1, 'interrupt must settle the active turn even when the adapter is silent');
  assert.equal(terminals[0]?.event.status, 'interrupted');
  assert.equal(terminals[0]?.execTurnId, 'turn-1');
});

test('host shutdown settles a silent active turn as interrupted', async () => {
  const harness = setup();
  await openSession(harness);
  await send(harness, 'turn-1');

  await harness.host.shutdown();

  const terminals = turnEvents(harness);
  assert.equal(terminals.length, 1, 'shutdown must settle the active turn before retiring its binding');
  assert.equal(terminals[0]?.event.status, 'interrupted');
  assert.equal(terminals[0]?.execTurnId, 'turn-1');
});

test('a confirmed stream exit settles an active turn as failed', async () => {
  const harness = setup();
  await openSession(harness);
  await send(harness, 'turn-1');
  harness.host.eventSink()('conversation-1', {
    eventId: 'stream-exit',
    bindingGeneration: 1,
    bindingExit: 'stream_error',
    event: {
      kind: 'error',
      failure: { code: 'native_protocol_error', message: 'The native stream stopped.', retryable: true },
    },
  });

  const terminals = turnEvents(harness);
  assert.equal(terminals.length, 1, 'a confirmed stream exit must synthesize one terminal');
  assert.equal(terminals[0]?.event.status, 'failed');
  assert.equal(terminals[0]?.execTurnId, 'turn-1');
});
