import { act } from 'react';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { LoopView } from '../../model/contracts.js';
import { LoopDetailPage } from '../LoopDetailPage.js';

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string): string => readFileSync(resolve(here, path), 'utf8');
const timestamp = 1_757_000_000_000;

function loop(overrides: Partial<LoopView> = {}): LoopView {
  return {
    id: 'loop_1', projectId: 'project_1', name: 'Dependency drift',
    objective: 'Watch dependency drift.', state: 'enabled',
    schedule: { localTime: '01:00', weekdays: 0b111_1111, timezone: 'UTC' },
    maxRunSeconds: 7200, version: 1, nextDueAtMs: timestamp + 86_400_000,
    projectName: 'Exec', ...overrides,
  };
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.querySelectorAll('[role="menu"]').forEach((menu) => menu.remove());
});

test('edits a recurring definition, with run history on this page', async () => {
  const onEdit = vi.fn();
  await act(async () => root.render(
    <LoopDetailPage
      loop={loop()}
      busy={false}
      onBack={vi.fn()}
      onEdit={onEdit}
      onTogglePause={vi.fn()}
      onDelete={vi.fn()}
    />,
  ));

  expect(host.textContent).toContain('Daily at 01:00');
  expect(host.textContent).not.toContain('Goal board');
  await act(async () => [...host.querySelectorAll<HTMLButtonElement>('button')]
    .find((button) => button.textContent === 'Edit schedule')?.click());
  expect(onEdit).toHaveBeenCalledOnce();
});

test('the active detail screen has no Loop run-history dependency', () => {
  const detail = read('../LoopDetailPage.tsx');

  expect(detail).not.toContain('useLoopRuns');
  expect(detail).not.toContain('LoopDetailRunsTab');
  expect(detail).not.toContain('Run now');
  expect(detail).not.toContain('console/');
});
