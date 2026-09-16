import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { LoopRun, ReportRead } from '../../model/contracts.js';
import { ReportDialog } from '../ReportDialog.js';

const mocks = vi.hoisted(() => ({ loopRunReport: vi.fn(), modal: vi.fn() }));

vi.mock('../../api.js', () => ({ loopRunReport: mocks.loopRunReport }));
vi.mock('../../../../components/Modal.js', () => ({
  Modal: ({ children, onClose, title, width }: {
    children: ReactNode;
    onClose: () => void;
    title: string;
    width?: number;
  }) => {
    mocks.modal({ title, width });
    return <section role="dialog" aria-label={title}><button onClick={onClose}>Close</button>{children}</section>;
  },
}));

const run: LoopRun = {
  id: 'run_1',
  loopId: 'loop_1',
  projectId: 'project_1',
  triggerKind: 'schedule',
  status: 'ready',
  scheduledForMs: null,
  version: 1,
  definitionVersion: 1,
  name: 'Dependency drift',
  maxRunSeconds: 60,
  deadlineAtMs: null,
  startedAtMs: null,
  terminalAtMs: null,
  reasonCode: null,
  createdAtMs: 1,
  updatedAtMs: 1,
};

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

async function render(read: ReportRead): Promise<void> {
  mocks.loopRunReport.mockResolvedValueOnce(read);
  await act(async () => {
    root.render(<ReportDialog run={run} onClose={vi.fn()} />);
    await Promise.resolve();
  });
}

test.each([
  [{ state: 'available', body: '# Ready', source: 'project' }, 'everybody who pulls it can read it.'],
  [{ state: 'available', body: '# Ready', source: 'branch' }, 'Merge that branch to share it with your team.'],
  [{ state: 'too-large' }, 'This report is too large to show.'],
  [{ state: 'not-pulled' }, 'This report is not on this computer yet.'],
  [{ state: 'not-written' }, 'This Run did not get far enough to write a report.'],
] satisfies Array<[ReportRead, string]>)('report read state preserves its honest recovery copy', async (read, expected) => {
  await render(read);

  expect(mocks.loopRunReport).toHaveBeenCalledWith('project_1', 'loop_1', 'run_1');
  expect(host.textContent).toContain(expected);
  expect(mocks.modal).toHaveBeenCalledWith({ title: 'Dependency drift report', width: 680 });
});

test('failed report reads retain the current dialog and its dismiss callback', async () => {
  const onClose = vi.fn();
  mocks.loopRunReport.mockRejectedValueOnce({ message: 'Could not read this report.' });
  await act(async () => {
    root.render(<ReportDialog run={run} onClose={onClose} />);
    await Promise.resolve();
  });

  expect(host.textContent).toContain('Could not read this report.');
  await act(async () => host.querySelector('button')?.click());
  expect(onClose).toHaveBeenCalledOnce();
});

test('a late report response cannot replace the report selected after it', async () => {
  let resolveFirst: (value: ReportRead) => void;
  let resolveSecond: (value: ReportRead) => void;
  const first = new Promise<ReportRead>((resolve) => { resolveFirst = resolve; });
  const second = new Promise<ReportRead>((resolve) => { resolveSecond = resolve; });
  mocks.loopRunReport.mockReturnValueOnce(first).mockReturnValueOnce(second);

  await act(async () => root.render(<ReportDialog run={run} onClose={vi.fn()} />));
  expect(host.textContent).toContain('Loading…');

  const nextRun = { ...run, id: 'run_2', name: 'Release notes' };
  await act(async () => root.render(<ReportDialog run={nextRun} onClose={vi.fn()} />));
  await act(async () => {
    resolveFirst!({ state: 'available', body: '# Old', source: 'project' });
    await Promise.resolve();
  });
  expect(host.textContent).toContain('Loading…');

  await act(async () => {
    resolveSecond!({ state: 'available', body: '# New', source: 'project' });
    await Promise.resolve();
  });
  expect(host.textContent).toContain('New');
  expect(host.textContent).not.toContain('Old');
});
