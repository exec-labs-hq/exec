/**
 * Live reasoning gets the same no-loss delivery as answer text, and the two never merge.
 *
 * Before the lane knew reasoning, a refused reasoning delta was offered once and dropped, so
 * thinking streamed under load arrived with holes.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import type { AdapterEvent } from '../src/harness-host/adapter.js';
import type { HarnessEvent } from '../src/harness-host/protocol.js';
import { HarnessTextLane } from '../src/harness-host/textLane.js';

const SESSION = 'conversation-1';
type Kind = 'message_delta' | 'reasoning_delta';

function delta(kind: Kind, itemId: string, text: string): AdapterEvent {
  return {
    eventId: `${kind}:${itemId}:${text}`,
    bindingGeneration: 1,
    execTurnId: 'exec-turn-1',
    event: { kind, itemId, text },
  };
}

/** A pipe that refuses while busy, and records only what reached the wire. */
function busyPipe() {
  const written: HarnessEvent[] = [];
  let busy = true;
  const waiters: Array<() => void> = [];
  return {
    written,
    transport: {
      tryEmit: (_sessionId: string | null, event: AdapterEvent): boolean => {
        if (busy) return false;
        written.push(event.event);
        return true;
      },
      whenIdle: (): Promise<void> => busy
        ? new Promise((resolve) => waiters.push(resolve))
        : Promise.resolve(),
    },
    release(): void {
      busy = false;
      for (const resolve of waiters.splice(0)) resolve();
    },
  };
}

test('a refused reasoning delta is held and delivered whole as reasoning', async () => {
  const pipe = busyPipe();
  const lane = new HarnessTextLane(pipe.transport);

  lane.deliver(SESSION, delta('reasoning_delta', 'rs-1', 'Checking '));
  lane.deliver(SESSION, delta('reasoning_delta', 'rs-1', 'the schema'));
  pipe.release();
  await lane.drain(SESSION);

  assert.deepEqual(pipe.written, [
    { kind: 'reasoning_delta', itemId: 'rs-1', text: 'Checking the schema' },
  ]);
});

test('reasoning and answer text with one item id stay separate, in order', async () => {
  const pipe = busyPipe();
  const lane = new HarnessTextLane(pipe.transport);

  lane.deliver(SESSION, delta('reasoning_delta', 'msg-1', 'Thinking'));
  lane.deliver(SESSION, delta('message_delta', 'msg-1', 'Answer'));
  pipe.release();
  await lane.drain(SESSION);

  assert.deepEqual(pipe.written, [
    { kind: 'reasoning_delta', itemId: 'msg-1', text: 'Thinking' },
    { kind: 'message_delta', itemId: 'msg-1', text: 'Answer' },
  ]);
});
