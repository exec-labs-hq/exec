import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import * as loopsApi from '../../api.js';
import { LoopsProvider } from '../../hooks/useLoopsIndex.js';
import type { LoopView } from '../../model/contracts.js';
import { LoopsPage } from '../../screens/LoopsPage.js';
import { LoopActionConfirmations } from '../LoopActionConfirmations.js';
import { LoopsIndexTable } from '../LoopsIndexTable.js';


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

test('LoopActionConfirmations names the Loop being deleted rather than only a schedule', async () => {
  await act(async () =>
    root.render(<LoopActionConfirmations confirmDelete={sample} onClearDelete={vi.fn()} onDelete={vi.fn()} />),
  );
  expect(document.body.textContent).toContain('Delete this Loop?');
});

test('LoopsPage keeps project filter toolbar visible when selected project has zero loops', async () => {
  vi.spyOn(loopsApi, 'loopList').mockResolvedValueOnce([
    sample,
    { ...sample, id: 'loop_2', projectId: 'project_2', projectName: 'Other repo' },
  ]);
  await act(async () =>
    root.render(
      <LoopsProvider userId="user_1">
        <LoopsPage
          projectId="project_empty"
          onOpenLoop={vi.fn()}
          onCreateLoop={vi.fn()}
          onDescribeLoop={vi.fn()}
          onOpenTemplates={vi.fn()}
          onUseTemplate={vi.fn()}
          onSelectProject={vi.fn()}
        />
      </LoopsProvider>,
    ),
  );
  expect(host.querySelector('[aria-label="Search loops"]')).not.toBeNull();
});

test('LoopsPage surfaces a retryable error banner instead of empty onboarding when loading fails', async () => {
  const spy = vi
    .spyOn(loopsApi, 'loopList')
    .mockRejectedValueOnce(new Error('Sign in to continue.'))
    .mockResolvedValueOnce([sample]);
  await act(async () =>
    root.render(
      <LoopsProvider userId="user_1">
        <LoopsPage
          projectId={null}
          onOpenLoop={vi.fn()}
          onCreateLoop={vi.fn()}
          onDescribeLoop={vi.fn()}
          onOpenTemplates={vi.fn()}
          onUseTemplate={vi.fn()}
          onSelectProject={vi.fn()}
        />
      </LoopsProvider>,
    ),
  );
  expect(document.body.textContent).toContain("Couldn't load Loops.");
  expect(host.textContent).not.toContain('Start from a template');
  const retry = [...host.querySelectorAll('button')].find((btn) => btn.textContent === 'Try again');
  expect(retry).toBeDefined();
  await act(async () => retry?.click());
  expect(spy).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain('Dependency drift');
});
