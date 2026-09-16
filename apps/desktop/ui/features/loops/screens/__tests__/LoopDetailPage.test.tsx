import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { LoopRun, LoopView } from '../../model/contracts.js';
import { LoopDetailPage } from '../LoopDetailPage.js';

const mocks = vi.hoisted(() => ({ useLoopRuns: vi.fn() }));
vi.mock('../../hooks/useLoopRuns.js', () => ({ useLoopRuns: mocks.useLoopRuns }));

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string): string => readFileSync(resolve(here, path), 'utf8');

const timestamp = 1_757_000_000_000;

function loop(overrides: Partial<LoopView> = {}): LoopView {
  return {
    id: 'loop_1', organizationId: 'org_1', projectId: 'project_1', name: 'Dependency drift',
    objective: 'Watch dependency drift.', type: 'scheduled', state: 'enabled',
    schedule: { localTime: '01:00', weekdays: 0b111_1111, timezone: 'UTC' },
    maxRunSeconds: 7200, version: 1, nextDueAtMs: timestamp + 86_400_000,
    createdAtMs: timestamp, updatedAtMs: timestamp, projectName: 'Exec', latestRun: null,
    latestDecision: null, syncState: 'synced', ...overrides,
  };
}

function run(overrides: Partial<LoopRun> = {}): LoopRun {
  return {
    id: 'run_1', loopId: 'loop_1', projectId: 'project_1', triggerKind: 'schedule',
    status: 'ready', scheduledForMs: timestamp, version: 1, definitionVersion: 1,
    name: 'Dependency drift', maxRunSeconds: 7200, deadlineAtMs: timestamp + 7_200_000,
    startedAtMs: timestamp, terminalAtMs: null, reasonCode: null, createdAtMs: timestamp,
    updatedAtMs: timestamp, ...overrides,
  };
}

let host: HTMLDivElement;
let root: Root;

const actions = () => ({
  onSelectTab: vi.fn(), onRunNow: vi.fn(), onEdit: vi.fn(), onTogglePause: vi.fn(),
  onDelete: vi.fn(), onOpenRun: vi.fn(), onOpenReport: vi.fn(), onStopRun: vi.fn(),
  onRetryRun: vi.fn(), onRetrySync: vi.fn(), onAcknowledgeRun: vi.fn(), onBack: vi.fn(),
});

async function render(overrides: Partial<React.ComponentProps<typeof LoopDetailPage>> = {}) {
  const next = { loop: loop(), tab: 'overview' as const, busy: false, ...actions(), ...overrides };
  await act(async () => root.render(<LoopDetailPage {...next} />));
  return next;
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  mocks.useLoopRuns.mockReturnValue({ runs: [], status: 'ready', hasMore: false, loadingMore: false, loadMore: vi.fn(), refresh: vi.fn() });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.querySelectorAll('[role="menu"]').forEach((menu) => menu.remove());
});

test('preserves route tabs, action callbacks, and keyboard-aware overflow controls', async () => {
  const next = await render({ loop: loop({ syncState: 'needs-attention' }) });

  expect(host.textContent).toContain('Daily at 01:00');
  await act(async () => host.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="false"]')?.click());
  expect(next.onSelectTab).toHaveBeenCalledWith('runs');
  await act(async () => [...host.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Run now')?.click());
  expect(next.onRunNow).toHaveBeenCalledOnce();
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="More actions for Dependency drift"]')?.click());
  const menu = document.body.querySelector<HTMLDivElement>('[role="menu"]');
  expect(menu?.textContent).toContain('Pause Loop');
  await act(async () => menu?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(document.activeElement).toBe(host.querySelector('[aria-label="More actions for Dependency drift"]'));
});

test('preserves current, attention, Runs filtering, and run action routing', async () => {
  const ready = run();
  const blocked = run({ id: 'run_2', status: 'blocked', reasonCode: 'workspace_busy', terminalAtMs: timestamp });
  const stopped = run({ id: 'run_3', status: 'stopped', terminalAtMs: timestamp });
  mocks.useLoopRuns.mockReturnValue({ runs: [ready, blocked, stopped], status: 'ready', hasMore: true, loadingMore: false, loadMore: vi.fn(), refresh: vi.fn() });
  const next = await render({ tab: 'runs' });

  expect(host.textContent).toContain('Workspace ready');
  await act(async () => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((button) => button.textContent === 'Needs attention')?.click());
  expect(host.textContent).toContain('Blocked');
  expect(host.textContent).not.toContain('Workspace ready');
  await act(async () => [...host.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Open')?.click());
  expect(next.onOpenRun).toHaveBeenCalledWith(blocked);
  await act(async () => [...host.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Retry')?.click());
  expect(next.onRetryRun).toHaveBeenCalledWith(blocked);
});

test('the final Detail screen owns the run view', () => {
  const detail = read('../LoopDetailPage.tsx');

  expect(detail).toContain('useLoopRuns');
  expect(detail).not.toContain('console/');
});
