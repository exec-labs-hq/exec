import assert from 'node:assert/strict';
import test from 'node:test';

import type { StartupSnapshot } from '../ui/shared/events.js';
import { formatStartupBytes, startupDetail } from '../ui/startup/startup-state.js';

test('migration space copy reports an actionable bounded amount', () => {
  const snapshot: StartupSnapshot = {
    status: 'blocked',
    phase: 'insufficient_space',
    title: 'Exec needs more free space',
    message: 'Your existing data has not been changed.',
    retryable: true,
    requiredAdditionalBytes: 12.4 * 1024 ** 3,
  };

  assert.equal(formatStartupBytes(snapshot.requiredAdditionalBytes ?? 0), '12.4 GB');
  assert.equal(
    startupDetail(snapshot),
    'Free at least 12.4 GB to update your saved conversations. Your existing data has not been changed.',
  );
});

test('migration progress copy does not expose storage implementation terms', () => {
  const snapshot: StartupSnapshot = {
    status: 'progress',
    phase: 'verifying_update',
    title: 'Preparing your conversations',
    message: 'Verifying the update',
    retryable: false,
    requiredAdditionalBytes: null,
  };

  const copy = `${snapshot.title} ${startupDetail(snapshot)}`.toLowerCase();
  for (const internalTerm of ['sqlite', 'schema', 'wal', 'migration', 'transaction']) {
    assert.equal(copy.includes(internalTerm), false);
  }
});
