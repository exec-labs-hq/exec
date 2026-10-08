import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { CodingHarnessUsageReport } from '../../model/contracts.js';
import type { UsagePeriod } from '../../model/period.js';
import { bucket, report } from '../../model/__tests__/fixtures.js';
import { useUsageReport, type UsageReportState } from '../useUsageReport.js';

const mocks = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('../../api.js', () => ({ getCodingHarnessUsageReport: mocks.read }));

let host: HTMLDivElement;
let root: Root;
let latest: UsageReportState;

function Probe({ period }: { period: UsagePeriod }): null {
  latest = useUsageReport(period);
  return null;
}

const render = (period: UsagePeriod) => act(async () => root.render(<Probe period={period} />));
const withTokens = (lookbackDays: number): CodingHarnessUsageReport => report({
  lookbackDays,
  buckets: [bucket({ day: '2026-10-08', harnessId: 'codex', model: 'm' })],
});

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  root = createRoot(host);
  mocks.read.mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
});

test('reads once on mount and exposes a summary only after the read lands', async () => {
  let resolve!: (value: CodingHarnessUsageReport) => void;
  mocks.read.mockReturnValue(new Promise((done) => { resolve = done; }));
  await render('30d');
  expect(latest.summary).toBeNull();
  expect(latest.refreshing).toBe(true);

  await act(async () => resolve(withTokens(30)));

  expect(latest.summary?.totals.tokens).toBe(100);
  expect(latest.refreshing).toBe(false);
  expect(mocks.read).toHaveBeenCalledTimes(1);
  expect(mocks.read).toHaveBeenCalledWith(30);
});

test('a slow read for an old period can never replace the current one', async () => {
  let resolveOld!: (value: CodingHarnessUsageReport) => void;
  mocks.read.mockReturnValueOnce(new Promise((done) => { resolveOld = done; }));
  mocks.read.mockResolvedValueOnce(withTokens(7));
  await render('30d');
  await render('7d');
  expect(latest.summary?.days).toHaveLength(7);

  await act(async () => resolveOld(withTokens(30)));

  expect(latest.summary?.days).toHaveLength(7);
});

test('the previous period is never shown as the new one while it loads', async () => {
  mocks.read.mockResolvedValueOnce(withTokens(30));
  await render('30d');
  expect(latest.summary).not.toBeNull();

  mocks.read.mockReturnValueOnce(new Promise(() => {}));
  await render('90d');

  expect(latest.summary).toBeNull();
});

test('a failed first read is an error, never an empty report', async () => {
  mocks.read.mockRejectedValue(new Error('boom'));
  await render('30d');
  expect(latest.summary).toBeNull();
  expect(latest.error).toBe("Couldn't read usage. Try again.");
});

test('a failed refresh keeps the last good report and reports the error', async () => {
  mocks.read.mockResolvedValueOnce(withTokens(30));
  await render('30d');
  mocks.read.mockRejectedValueOnce(new Error('boom'));

  await act(async () => latest.refresh());

  expect(latest.summary?.totals.tokens).toBe(100);
  expect(latest.error).not.toBeNull();
});
