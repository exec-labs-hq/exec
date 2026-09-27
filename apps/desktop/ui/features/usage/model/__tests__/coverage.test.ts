import { expect, test } from 'vitest';

import { usageCoverage } from '../coverage.js';

test('usage coverage keeps older local history visible outside the selected period', () => {
  expect(usageCoverage({
    integrationId: 'antigravity',
    displayName: 'Antigravity',
    state: 'no_recent_activity',
    recordsExamined: 0,
    recordsAdmitted: 0,
    recordsOmitted: 0,
    stale: false,
  })).toEqual({
    id: 'antigravity',
    harness: 'Antigravity',
    state: 'complete',
    description: 'Older activity may be outside this period.',
  });
});
