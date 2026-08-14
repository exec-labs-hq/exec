import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  HarnessRateTraceWriter,
  deliveryClassForEvent,
  type HarnessRateTraceRecord,
} from '../src/harness-host/rateTrace.js';
import {
  calibrateRateTraces,
  parseRateTraceLine,
} from '../src/harness-host/rateCalibration.js';

test('the physical rate trace schema cannot contain harness payloads', () => {
  const directory = mkdtempSync(join(tmpdir(), 'exec-harness-rate-'));
  const path = join(directory, 'trace.ndjson');
  try {
    const failures: string[] = [];
    const writer = new HarnessRateTraceWriter(path, (category) => failures.push(category));
    writer.record({
      harnessId: 'codex',
      deliveryClass: 'durable',
      semanticEventKind: 'message_completed',
      encodedBytes: 4_096,
    });
    writer.close();

    const record = JSON.parse(readFileSync(path, 'utf8')) as HarnessRateTraceRecord;
    assert.deepEqual(Object.keys(record).sort(), [
      'deliveryClass',
      'encodedBytes',
      'harnessId',
      'monotonicUs',
      'schemaVersion',
      'semanticEventKind',
    ]);
    assert.equal(statSync(path).mode & 0o077, 0, 'trace must not be group or world readable');
    assert.deepEqual(failures, []);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('the T0 classifier keeps state and deltas out of durable mutation rates', () => {
  assert.equal(deliveryClassForEvent({ kind: 'message_delta', itemId: 'i', text: 'secret' }), 'transient');
  assert.equal(deliveryClassForEvent({ kind: 'phase_changed', phase: 'working' }), 'coalesced');
  assert.equal(deliveryClassForEvent({ kind: 'usage', inputTokens: 1, outputTokens: 1 }), 'coalesced');
  assert.equal(deliveryClassForEvent({ kind: 'message_completed', itemId: 'i', text: 'secret' }), 'durable');
  assert.equal(deliveryClassForEvent({
    kind: 'activity',
    itemId: 'tool',
    label: 'Run command',
    status: 'completed',
  }), 'durable');
});

test('the calibration calculator derives the approved conservative capacity formula', () => {
  const records: HarnessRateTraceRecord[] = [];
  for (let second = 0; second < 100; second += 1) {
    const count = second === 99 ? 12 : second >= 95 ? 4 : 2;
    for (let index = 0; index < count; index += 1) {
      records.push({
        schemaVersion: 1,
        harnessId: 'codex',
        deliveryClass: 'durable',
        semanticEventKind: 'activity',
        encodedBytes: 1_024,
        monotonicUs: second * 1_000_000 + index,
      });
    }
  }

  const report = calibrateRateTraces([records]);
  assert.equal(report.designRate, 4);
  assert.equal(report.designBurst, 12);
  assert.equal(report.requiredTransactionsPerSecond, 96);
  assert.equal(report.transactionDurationGateMs, 5);
  assert.equal(report.harnesses.codex?.toolLifecycleMutations, records.length);
});

test('the calibration parser rejects every payload-bearing or unknown field', () => {
  const safe = {
    schemaVersion: 1,
    harnessId: 'codex',
    deliveryClass: 'durable',
    semanticEventKind: 'activity',
    encodedBytes: 1_024,
    monotonicUs: 1,
  };
  assert.deepEqual(parseRateTraceLine(JSON.stringify(safe)), safe);
  assert.throws(
    () => parseRateTraceLine(JSON.stringify({ ...safe, prompt: 'secret' })),
    /unknown or missing field/,
  );
  assert.throws(
    () => parseRateTraceLine(JSON.stringify({ ...safe, toolOutput: 'secret' })),
    /unknown or missing field/,
  );
});
