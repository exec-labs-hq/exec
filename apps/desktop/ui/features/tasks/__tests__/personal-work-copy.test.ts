import { expect, test } from 'vitest';
import type { WorkerView } from '../../orchestration/public.js';
import { personalWorkCopy } from '../model/personal-work-copy.js';

const worker = (status: 'checking' | 'ready' | 'partly_finished', generation = 2): WorkerView => ({
  liveness: 'ready', generation: 2, latestReportSource: 'explicit',
  personalReceipt: { generation, reportRevision: 17, source: 'explicit', status,
    declaredArtifacts: 2, resolvedArtifacts: status === 'ready' ? 2 : 1 },
} as WorkerView);

test('an explicit report stays checking until native resolution proves the current result', () => {
  expect(personalWorkCopy({ ...worker('ready'), personalReceipt: undefined })).toBe('Checking the result');
  expect(personalWorkCopy(worker('ready'))).toBe('Ready');
  expect(personalWorkCopy(worker('ready', 1))).toBe('Checking the result');
});

test('missing results stay partly finished and fallback reports never become Ready', () => {
  expect(personalWorkCopy(worker('partly_finished'))).toBe('Partly finished');
  const fallback = worker('ready');
  fallback.latestReportSource = 'fallback';
  fallback.personalReceipt!.source = 'fallback';
  expect(personalWorkCopy(fallback)).toBe('Finished without a report');
});

test('native result evidence does not override stopped or failed work', () => {
  expect(personalWorkCopy({ ...worker('ready'), liveness: 'failed' })).toBe('Could not finish');
  expect(personalWorkCopy({ ...worker('ready'), liveness: 'stopped' })).toBe('Stopped');
});

test.each(['working', 'starting', 'quiet', 'waiting_for_children', 'needs_parent'] as const)(
  'current-generation explicit receipts display before %s provider liveness settles', (liveness) => {
    for (const [status, copy] of [['ready', 'Ready'], ['partly_finished', 'Partly finished'], ['checking', 'Checking the result']] as const) {
      expect(personalWorkCopy({ ...worker(status), liveness })).toBe(copy);
    }
  },
);

test.each(['queued', 'starting', 'working', 'waiting_for_children', 'quiet', 'needs_parent'] as const)(
  'an open worker question takes priority while %s', (liveness) => {
    expect(personalWorkCopy({ ...worker('ready'), liveness, openQuestions: 1 })).toBe('Needs your answer');
  },
);

test.each([['failed', 'Could not finish'], ['stopped', 'Stopped'], ['stopping', 'Stopping']] as const)(
  '%s remains authoritative over questions and explicit receipts', (liveness, copy) => {
    expect(personalWorkCopy({ ...worker('ready'), liveness, openQuestions: 1 })).toBe(copy);
  },
);

test('stale or absent result proof cannot promote an active worker', () => {
  expect(personalWorkCopy({ ...worker('ready', 1), liveness: 'working' })).toBe('Working');
  expect(personalWorkCopy({ ...worker('ready', 1), liveness: 'starting' })).toBe('Starting');
  const unreported = { ...worker('checking'), liveness: 'working' as const, latestReportSource: null };
  unreported.personalReceipt!.source = null;
  expect(personalWorkCopy(unreported)).toBe('Working');
});

test('queued work describes native writer and dependency waits', () => {
  const queued = { ...worker('checking'), personalReceipt: undefined, liveness: 'queued' as const };
  expect(personalWorkCopy({ ...queued, waitingOn: { kind: 'writer_busy' } })).toBe('Waiting for another change');
  expect(personalWorkCopy({ ...queued, waitingOn: { kind: 'dependency_pending', title: 'Import design' } })).toBe('Waiting for Import design');
  expect(personalWorkCopy({ ...queued, waitingOn: { kind: 'dependency_pending' } })).toBe('Waiting for earlier work');
  expect(personalWorkCopy(queued)).toBe('Queued');
});

test('old wait metadata cannot override active or terminal work', () => {
  const waitingOn = { kind: 'writer_busy' as const };
  expect(personalWorkCopy({ ...worker('ready'), liveness: 'working', waitingOn })).toBe('Ready');
  expect(personalWorkCopy({ ...worker('ready'), liveness: 'stopped', waitingOn })).toBe('Stopped');
});

test.each(['stopped', 'failed'] as const)('%s restart interruptions stay truthful over receipts and questions', (liveness) => {
  for (const failureCode of ['app_restart', 'interrupted_before_start']) {
    expect(personalWorkCopy({ ...worker('ready'), liveness, failureCode, openQuestions: 1 })).toBe('Work was interrupted');
  }
});

test('an actual user stop stays Stopped', () => {
  expect(personalWorkCopy({ ...worker('ready'), liveness: 'stopped', failureCode: 'user_stopped', openQuestions: 1 })).toBe('Stopped');
});
