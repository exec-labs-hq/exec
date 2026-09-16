import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { TeamLoop } from '../../model/contracts.js';
import { TeamLoops } from '../TeamLoops.js';

const mocks = vi.hoisted(() => ({ cloudLoopList: vi.fn() }));

vi.mock('../../api.js', () => ({ cloudLoopList: mocks.cloudLoopList }));

const loop = (id: string): TeamLoop => ({
  id,
  name: `${id} name`,
  objective: `${id} objective`,
  type: 'scheduled',
  state: 'enabled',
  ownerUserId: 'person_1',
  projectName: 'Project',
  maxRunSeconds: 600,
  latestRun: {
    id: `${id}_run`,
    loopId: id,
    triggerKind: 'schedule',
    status: 'ready',
    projectedAt: '2026-09-15T10:00:00.000Z',
  },
});

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.clearAllMocks();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('no workspace does not query the cloud projection', async () => {
  await act(async () => root.render(<TeamLoops organizationId={null} localLoopIds={new Set()} />));

  expect(host.textContent).toContain('No workspace selected.');
  expect(mocks.cloudLoopList).not.toHaveBeenCalled();
});

test('only remote rows are shown and their detail remains read-only', async () => {
  const local = loop('local');
  const remote = loop('remote');
  mocks.cloudLoopList.mockResolvedValue({ loops: [local, remote] });

  await act(async () => {
    root.render(<TeamLoops organizationId="org_1" localLoopIds={new Set([local.id])} />);
    await Promise.resolve();
  });

  expect(host.textContent).not.toContain(local.name);
  const remoteRow = host.querySelector<HTMLButtonElement>(`[aria-label="${remote.name}, read only"]`);
  expect(remoteRow).not.toBeNull();
  await act(async () => remoteRow?.click());

  expect(host.textContent).toContain(remote.objective);
  expect(host.textContent).toContain("cannot be started, paused, or canceled from here.");
  expect(host.textContent).not.toContain('Run now');
});

test('a failed cloud projection offers a retry that retains the current scope', async () => {
  const remote = loop('remote');
  mocks.cloudLoopList.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ loops: [remote] });

  await act(async () => {
    root.render(<TeamLoops organizationId="org_1" localLoopIds={new Set()} />);
    await Promise.resolve();
  });
  expect(host.textContent).toContain("Your team's Loops could not be loaded.");

  const retry = [...host.querySelectorAll<HTMLButtonElement>('button')]
    .find((button) => button.textContent === 'Try again');
  await act(async () => {
    retry?.click();
    await Promise.resolve();
  });

  expect(mocks.cloudLoopList.mock.calls.map(([organizationId]) => organizationId)).toEqual(['org_1', 'org_1']);
  expect(host.textContent).toContain(remote.name);
});
