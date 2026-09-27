import assert from 'node:assert/strict';
import test from 'node:test';

import {
  MAX_PENDING_PREBIND_EVENTS,
  queuePendingPrebindEvent,
} from '../src/harness-host/packs/acp/prebindEvents.js';
import type { HarnessEvent } from '../src/harness-host/protocol.js';

test('ACP prebind event queues retain a bounded tail including the terminal failure', () => {
  const pending: Array<{ eventId: string; event: HarnessEvent }> = [];
  for (let index = 0; index < MAX_PENDING_PREBIND_EVENTS + 20; index += 1) {
    queuePendingPrebindEvent(pending, {
      eventId: `phase-${index}`,
      event: { kind: 'phase_changed', phase: 'working' },
    });
  }
  queuePendingPrebindEvent(pending, {
    eventId: 'terminal',
    event: {
      kind: 'error',
      failure: { code: 'native_protocol_error', message: 'stopped', retryable: true },
    },
    bindingExit: 'process_exit',
  });

  assert.equal(pending.length, MAX_PENDING_PREBIND_EVENTS);
  assert.equal(pending.at(-1)?.eventId, 'terminal');
});
