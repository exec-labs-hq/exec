import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import * as runsApi from '../../api/runs.js';
import { LoopConfigurationDefinition } from '../../components/LoopConfigurationDefinition.js';
import { emptyDraft } from '../../model/loop-configuration.js';
import type { LoopView } from '../../model/contracts.js';
import { LoopDetailPage } from '../LoopDetailPage.js';

const timestamp = 1_757_000_000_000;

function loop(overrides: Partial<LoopView> = {}): LoopView {
  return {
    id: 'loop_1', projectId: 'project_1', name: 'Dependency drift',
    goal: 'Watch dependency drift.', state: 'enabled',
    schedule: { times: ['01:00'], weekdays: 0b111_1111, timezone: 'UTC' },
    timeLimitSeconds: 7200, version: 1, nextDueAtMs: timestamp + 86_400_000,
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
    .find((button) => button.textContent === 'Edit')?.click());
  expect(onEdit).toHaveBeenCalledOnce();
});

test('manual Loop empty run history does not tell user to wait for a schedule', async () => {
  vi.spyOn(runsApi, 'loopGet').mockResolvedValueOnce({ runs: { items: [], nextCursor: null } } as never);
  await act(async () =>
    root.render(
      <LoopDetailPage
        loop={loop({ schedule: null, nextDueAtMs: null })}
        busy={false}
        onBack={vi.fn()}
        onEdit={vi.fn()}
        onTogglePause={vi.fn()}
        onDelete={vi.fn()}
      />,
    ),
  );
  expect(host.textContent).toContain('Use Run now');
  expect(host.textContent).not.toContain('wait for the schedule');
});

test('clicking Name row label focuses the Name input control', async () => {
  await act(async () =>
    root.render(
      <LoopConfigurationDefinition
        draft={emptyDraft('project_1')}
        editing={false}
        projectOptions={[{ value: 'project_1', label: 'Exec' }]}
        onUpdate={vi.fn()}
      />,
    ),
  );
  const nameLabel = [...host.querySelectorAll('label, span')].find((el) => el.textContent === 'Name');
  expect(nameLabel).toBeDefined();
  await act(async () => (nameLabel as HTMLElement).click());
  expect(document.activeElement?.tagName).toBe('INPUT');
});
