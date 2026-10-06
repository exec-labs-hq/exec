import { act } from 'react';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { LoopView } from '../../model/contracts.js';
import { LoopsIndexTable } from '../LoopsIndexTable.js';

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string): string => readFileSync(resolve(here, path), 'utf8');

const sample: LoopView = {
  id: 'loop_1', projectId: 'project_1', projectName: 'Exec desktop',
  name: 'Dependency drift', goal: 'Inspect dependency updates.', state: 'enabled',
  schedule: { times: ['09:00'], weekdays: 0b001_1111, timezone: 'UTC' }, timeLimitSeconds: 7200,
  version: 1, nextDueAtMs: null,
};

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
});

test('row remains a labelled keyboard button with one open callback', async () => {
  const onOpenLoop = vi.fn();
  await act(async () => root.render(<LoopsIndexTable loops={[sample]} onOpenLoop={onOpenLoop} />));
  const row = host.querySelector<HTMLButtonElement>('[aria-label="Dependency drift, Waiting"]');
  expect(row).not.toBeNull();
  await act(async () => row?.click());
  expect(onOpenLoop).toHaveBeenCalledWith('loop_1');
});

test('definition index leaves have no execution or Team projection dependency', () => {
  for (const path of [
    '../../model/loop-index-filters.ts',
    '../../hooks/useLoopsPageController.ts',
    '../LoopTemplateCards.tsx',
    '../LoopsStartCards.tsx',
    '../LoopsStartHere.tsx',
    '../LoopsIndexToolbar.tsx',
    '../LoopsIndexTable.tsx',
    '../../screens/LoopsPage.tsx',
  ]) {
    const source = read(path);
    expect(source).not.toContain('console/');
  }
  expect(read('../../screens/LoopsPage.tsx')).not.toContain('TeamLoops');
  expect(read('../LoopsIndexTable.tsx')).not.toContain('invokeFinite');
  expect(read('../LoopsIndexTable.tsx')).toContain('loopState(loop)');
});
