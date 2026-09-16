import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));

vi.mock('../../../platform/tauri/client.js', () => ({ invokeFinite: mocks.invokeFinite }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.resetModules();
});

test('browser preview preserves reported usage facts and incomplete-cost truthfulness', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-10T12:00:00.000Z'));
  const api = await import('../api.js');

  const report = await api.getCodingHarnessUsageReport('p-exec', 1);

  expect(report).toMatchObject({
    generatedAt: 1_773_144_000,
    lookbackDays: 1,
    summary: {
      inputTokens: 483_900,
      outputTokens: 77_700,
      totalTokens: 561_600,
      cost: { currency: 'USD', costUsd: 4.22, accuracy: 'partial' },
    },
  });
  expect(report.repositories[0]?.byHarness).toMatchObject([
    { harnessId: 'pi', summary: { cost: { costUsd: 5.1, accuracy: 'harness_reported' } } },
    { harnessId: 'codex', summary: { cost: { costUsd: null, accuracy: 'unavailable' } } },
  ]);
  expect(report.coverage.map(({ integrationId, state }) => ({ integrationId, state }))).toEqual([
    { integrationId: 'antigravity', state: 'unsupported_history' },
    { integrationId: 'claude_code', state: 'partial' },
    { integrationId: 'codex', state: 'ready' },
    { integrationId: 'opencode', state: 'ready' },
    { integrationId: 'pi', state: 'ready' },
  ]);
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
});

test('native usage report calls the exact finite command and payload', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  const nativeReport = { generatedAt: 1, lookbackDays: 7 };
  mocks.invokeFinite.mockResolvedValue(nativeReport);
  const api = await import('../api.js');

  await expect(api.getCodingHarnessUsageReport(null, 7)).resolves.toBe(nativeReport);
  expect(mocks.invokeFinite.mock.calls).toEqual([[
    'coding_harness_usage_report',
    { repository_id: null, lookback_days: 7 },
  ]]);
});
