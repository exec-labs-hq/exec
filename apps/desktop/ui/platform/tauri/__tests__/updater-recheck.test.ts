import { expect, test } from 'vitest';

import { APP_UPDATE_RECHECK_AFTER_MS, shouldRecheckAppUpdate, type AppUpdateSnapshot } from '../updater.js';

const NOW = 1_800_000_000_000;
const snap = (overrides: Partial<AppUpdateSnapshot>): AppUpdateSnapshot => ({
  currentVersion: '0.1.0', phase: 'up_to_date', available: null, downloadedBytes: 0, totalBytes: null,
  canInstallInPlace: true, installBlockReason: null, checkedAtMs: NOW, failure: null, ...overrides,
});

test('re-checks only a settled state whose last check is old enough', () => {
  expect(shouldRecheckAppUpdate(snap({ checkedAtMs: NOW - APP_UPDATE_RECHECK_AFTER_MS }), null, NOW)).toBe(true);
  expect(shouldRecheckAppUpdate(snap({ checkedAtMs: NOW - APP_UPDATE_RECHECK_AFTER_MS + 1 }), null, NOW)).toBe(false);
  expect(shouldRecheckAppUpdate(snap({ phase: 'idle', checkedAtMs: null }), null, NOW)).toBe(true);
});

test('a failed or recent attempt backs off, and busy or pending states are left alone', () => {
  expect(shouldRecheckAppUpdate(snap({ phase: 'idle', checkedAtMs: null }), NOW - 1000, NOW)).toBe(false);
  for (const phase of ['checking', 'available', 'downloading', 'verifying', 'installing', 'restarting', 'unconfigured'] as const) {
    expect(shouldRecheckAppUpdate(snap({ phase, checkedAtMs: null }), null, NOW)).toBe(false);
  }
});
