import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));

vi.mock('../../../platform/tauri/client.js', () => ({ invokeFinite: mocks.invokeFinite }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.resetModules();
});

test('the browser preview serves a complete, internally consistent report', async () => {
  const { getCodingHarnessUsageReport } = await import('../api.js');
  const report = await getCodingHarnessUsageReport(7);

  expect(report.lookbackDays).toBe(7);
  expect(new Set(report.buckets.map((bucket) => bucket.day)).size).toBe(7);
  expect(report.buckets.every((bucket) => Object.values(bucket.tokens).every(Number.isInteger))).toBe(true);
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
});

test('the desktop app asks native code machine-wide for the period, with no repository scope', async () => {
  Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {}, configurable: true });
  mocks.invokeFinite.mockResolvedValue({ lookbackDays: 30 });
  const { getCodingHarnessUsageReport } = await import('../api.js');

  await getCodingHarnessUsageReport(30);

  expect(mocks.invokeFinite).toHaveBeenCalledWith('coding_harness_usage_report', { lookback_days: 30 });
});
