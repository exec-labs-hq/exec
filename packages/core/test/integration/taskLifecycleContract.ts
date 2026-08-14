import assert from 'node:assert/strict';

import type { HarnessEvent } from '../../src/harness-host/protocol.js';

export interface TaskLifecycleRecord {
  readonly event: HarnessEvent;
  readonly execTurnId?: string;
}

interface TaskLifecycleExpectation {
  readonly execTurnId?: string;
  readonly terminalStatus?: 'completed' | 'interrupted' | 'failed' | 'cancelled';
}

/**
 * Universal adapter contract for one admitted Exec task.
 *
 * Native protocols may contain any number of smaller iterations, but their
 * projection must contain one start, one terminal result, stable ownership,
 * and no durable task output after settlement.
 */
export function assertTaskLifecycleContract(
  records: readonly TaskLifecycleRecord[],
  expectation: TaskLifecycleExpectation = {},
): void {
  const turns = records
    .map((record, index) => ({ record, index }))
    .filter(({ record }) => record.event.kind === 'turn');
  const started = turns.filter(({ record }) =>
    record.event.kind === 'turn' && record.event.status === 'started'
  );
  const terminal = turns.filter(({ record }) =>
    record.event.kind === 'turn' && record.event.status !== 'started'
  );

  assert.equal(started.length, 1, 'one admitted Exec task must start exactly once');
  assert.equal(terminal.length, 1, 'one admitted Exec task must settle exactly once');
  const terminalRecord = terminal[0];
  assert.ok(terminalRecord);
  if (!terminalRecord || terminalRecord.record.event.kind !== 'turn') return;
  if (expectation.terminalStatus) {
    assert.equal(terminalRecord.record.event.status, expectation.terminalStatus);
  }

  const durableTaskKinds = new Set([
    'turn',
    'item_upsert',
    'message_completed',
    'activity',
    'approval_request',
    'question',
    'error',
  ]);
  const taskRecords = records
    .map((record, index) => ({ record, index }))
    .filter(({ record }) => durableTaskKinds.has(record.event.kind));
  assert.equal(
    taskRecords.at(-1)?.index,
    terminalRecord.index,
    'the terminal result must follow every durable task item',
  );

  if (expectation.execTurnId) {
    assert.deepEqual(
      taskRecords.map(({ record }) => record.execTurnId),
      taskRecords.map(() => expectation.execTurnId),
      'every durable task event must retain the admitted Exec turn identity',
    );
  }
}
