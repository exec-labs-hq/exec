import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { CodingHarnessUsageReport } from '../../model/contracts.js';
import { bucket, report } from '../../model/__tests__/fixtures.js';
import { UsagePage } from '../UsagePage.js';

const mocks = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('../../api.js', () => ({ getCodingHarnessUsageReport: mocks.read }));

let host: HTMLDivElement;
let root: Root;

const mount = async (result: Promise<CodingHarnessUsageReport>) => {
  mocks.read.mockReturnValue(result);
  await act(async () => root.render(<UsagePage />));
};
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  mocks.read.mockReset();
});

test('shows a loading state, never "unavailable", while the first read is pending', async () => {
  await mount(new Promise(() => {}));
  expect(host.querySelector('[aria-label="Loading usage"]')).not.toBeNull();
  expect(host.textContent).not.toMatch(/unavailable/i);
});

test('shows totals, the chart, and the breakdown once usage is read', async () => {
  await mount(Promise.resolve(report({
    lookbackDays: 30,
    buckets: [bucket({ day: '2026-10-08', harnessId: 'codex', model: 'gpt-5.2-codex' })],
  })));
  await settle();

  expect(host.textContent).toContain('Tokens processed');
  expect(host.textContent).toContain('100');
  expect(host.textContent).toContain('$1.50');
  expect(host.querySelector('svg[aria-label="Daily tokens usage"]')).not.toBeNull();
  expect(host.textContent).toContain('Codex');
  expect(host.textContent).not.toMatch(/partly read|couldn't be read/);
});

test('says so when nothing was recorded, and still names a harness that could not be read', async () => {
  await mount(Promise.resolve(report({
    lookbackDays: 30,
    harnesses: [{ harnessId: 'codex', displayName: 'Codex', status: 'failed' }],
  })));
  await settle();

  expect(host.textContent).toContain('No coding agent activity in this period.');
  expect(host.textContent).toContain("Usage from Codex couldn't be read.");
  expect(host.textContent).not.toContain('Tokens processed');
});

test('a failed first read offers a retry instead of zeros', async () => {
  await mount(Promise.reject(new Error('boom')));
  await settle();

  expect(host.textContent).toContain('Usage unavailable');
  expect(document.body.textContent).toContain('Try again');
  expect(host.textContent).not.toContain('Tokens processed');
});
