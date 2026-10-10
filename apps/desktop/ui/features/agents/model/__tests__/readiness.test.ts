import { expect, test } from 'vitest';

import { readinessLabel } from '../readiness.js';

test('agent settings label a ready agent Enabled, never Ready', () => {
  expect(readinessLabel('ready')).toBe('Enabled');
  expect(readinessLabel('not_installed')).toBe('Not installed');
});
