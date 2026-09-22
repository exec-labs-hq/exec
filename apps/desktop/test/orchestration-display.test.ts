import assert from 'node:assert/strict';
import test from 'node:test';
import {
  elapsedLabel,
  delegationReceiptSentence,
  failureSentence,
  livenessLabel,
  openableWorker,
  parentStatusSentence,
  runAggregate,
  workingCount,
  type DelegationReceiptView,
  type RunView,
  type WorkerView,
} from '../ui/features/orchestration/model/contracts.js';

/**
 * The display derivations decide what a person is told a run is doing, so their
 * priority order and their refusal to fabricate are worth pinning. Native owns
 * the durable facts; these functions only turn them into honest words.
 */

function worker(overrides: Partial<WorkerView>): WorkerView {
  return {
    id: 'worker-1',
    roleId: 'role-1',
    roleName: 'Implementer',
    planner: false,
    title: 'Implement the change',
    mutationCapability: 'mutating',
    liveness: 'working',
    generation: 1,
    interfaceMode: 'managed',
    harnessId: 'codex',
    modelId: null,
    conversationId: 'conv-1',
    lastActivity: null,
    latestReport: null,
    lastEventAtMs: 0,
    startedAtMs: 0,
    endedAtMs: null,
    mayHaveMutated: true,
    failureCode: null,
    holdsWriteLease: true,
    ...overrides,
  } as WorkerView;
}

function run(workers: WorkerView[], receipts?: DelegationReceiptView[]): RunView {
  return {
    runId: 'run-1',
    threadId: 'thread-1',
    parentConversationId: 'parent-1',
    parentTitle: 'Auth refactor',
    createdAtMs: 0,
    planDecision: null,
    workers,
    receipts,
  };
}

test('a worker needing its parent outranks any live work in the aggregate', () => {
  const aggregate = runAggregate(
    run([
      worker({ id: 'a', liveness: 'working' }),
      worker({ id: 'b', roleName: 'Reviewer', liveness: 'needs_parent' }),
    ]),
  );
  assert.equal(aggregate, 'needs_parent');
});

test('a run is only stopped when nothing is still live', () => {
  assert.equal(
    runAggregate(run([worker({ liveness: 'stopped' }), worker({ id: 'b', liveness: 'working' })])),
    'working',
  );
  assert.equal(runAggregate(run([worker({ liveness: 'stopped' })])), 'stopped');
});

test('a preparing run has no working worker yet', () => {
  assert.equal(runAggregate(run([worker({ liveness: 'starting' })])), 'preparing');
  assert.equal(workingCount(run([worker({ liveness: 'starting' })])), 0);
  assert.equal(workingCount(run([worker({ liveness: 'working' }), worker({ id: 'b', liveness: 'quiet' })])), 2);
});

test('active work outranks a queued delegation receipt', () => {
  const receipt: DelegationReceiptView = {
    id: 'receipt-1', roleId: 'builtin_reviewer', state: 'queued', workerId: null, queueId: 'queue-1',
    failureCode: null, failureMessage: null, createdAtMs: 0, updatedAtMs: 0,
  };
  assert.equal(runAggregate(run([worker({ liveness: 'working' })], [receipt])), 'working');
});

test('receipt copy is shown when a delegation never creates a worker', () => {
  const receipt: DelegationReceiptView = {
    id: 'receipt-1', roleId: 'builtin_implementer', state: 'refused', workerId: null, queueId: null,
    failureCode: 'agent_disabled', failureMessage: 'Enable a coding agent in Settings.', createdAtMs: 0, updatedAtMs: 0,
  };
  assert.equal(delegationReceiptSentence(receipt), 'Enable a coding agent in Settings.');
  assert.equal(parentStatusSentence(run([], [receipt]), 0), 'Enable a coding agent in Settings.');
});

test('a terminal worker is an openable delegated tab', () => {
  const terminal = worker({ interfaceMode: 'terminal', conversationId: null, terminalSlotId: 'worker-1-g1' });
  assert.equal(openableWorker(run([terminal]))?.id, terminal.id);
});

test('a quiet worker is never labelled stopped', () => {
  assert.equal(livenessLabel(worker({ liveness: 'quiet' })), 'No recent update');
  assert.notEqual(livenessLabel(worker({ liveness: 'quiet' })), 'Stopped');
});

test('a restart failure names the honest recovery, never a silent success', () => {
  const sentence = failureSentence('app_restart');
  assert.match(sentence ?? '', /Review changes before retrying/);
  assert.equal(failureSentence(null), null);
});

test('elapsed time is null before a worker starts and compact afterwards', () => {
  assert.equal(elapsedLabel(null, 1_000), null);
  assert.equal(elapsedLabel(0, 12 * 60_000), '12m');
  assert.equal(elapsedLabel(0, 2 * 60 * 60_000), '2h');
});
