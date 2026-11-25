import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { onToastDispatchedForTest } from '../../../../components/toast.js';
import type { TerminalArtifact, TerminalArtifactsPort } from '../../model/artifacts.js';
import { TerminalView, type TerminalViewProps } from '../TerminalView.js';

const mockSessionState = vi.fn();
const mockRestart = vi.fn();

vi.mock('../../runtime/useTerminalSessionState.js', () => ({
  useTerminalSessionState: (...args: unknown[]) => mockSessionState(...args),
  restartTerminalSession: (...args: unknown[]) => mockRestart(...args),
}));

vi.mock('../../../orchestration/public.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../orchestration/public.js')>(),
  useThreadRun: () => null,
}));

const draftArtifact: TerminalArtifact = {
  artifactId: 'art_1',
  slug: 'page-qa',
  title: 'Page QA',
  draft: true,
};
const savedArtifact: TerminalArtifact = {
  artifactId: 'art_2',
  slug: 'benchmarks',
  title: 'Benchmarks',
  draft: false,
};

function createPort(overrides: Partial<TerminalArtifactsPort> = {}): TerminalArtifactsPort {
  return {
    changedSince: vi.fn().mockResolvedValue([draftArtifact, savedArtifact]),
    open: vi.fn().mockResolvedValue(undefined),
    save: vi.fn().mockResolvedValue('saved'),
    ...overrides,
  };
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  mockSessionState.mockReset();
  mockRestart.mockReset();
  mockSessionState.mockReturnValue({ state: 'running', outputBytes: 128, lastFailure: null });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function renderView(props: Partial<TerminalViewProps> = {}): Promise<void> {
  await act(async () => {
    root.render(
      <TerminalView
        slotId="slot-1"
        title="Claude Code"
        threadId="thread-1"
        cwd="/repo"
        launch={{ kind: 'agent', agentId: 'claude', agentName: 'Claude Code', icon: 'claude' }}
        {...props}
      />,
    );
  });
}

test('plain shell terminals render no agent status strip and do not query artifacts', async () => {
  const port = createPort();
  await renderView({ launch: { kind: 'shell' }, artifacts: port });
  expect(host.querySelector('[role="status"]')).toBeNull();
  expect(port.changedSince).not.toHaveBeenCalled();
});

test('archived terminal tabs render the archived view without querying artifacts', async () => {
  const port = createPort();
  await renderView({ pausedByArchive: true, artifacts: port });
  expect(port.changedSince).not.toHaveBeenCalled();
});

test('terminal agent sessions render the floating bottom-right pill, omit the running agent name, and show Empty when no artifacts exist yet', async () => {
  const emptyPort = createPort({ changedSince: vi.fn().mockResolvedValue([]) });
  await renderView({ artifacts: emptyPort });

  const pill = host.querySelector('[role="status"]')!;
  expect(pill).not.toBeNull();
  expect(pill.textContent).not.toContain('Claude Code');

  const emptyBadge = pill.querySelector<HTMLButtonElement>('button[aria-label="No artifacts"]')!;
  expect(emptyBadge).not.toBeNull();
  expect(emptyBadge.textContent).toContain('0');

  await act(async () => {
    emptyBadge.click();
  });
  const emptyDialog = document.body.querySelector('[role="dialog"][aria-label="Session artifacts"]')!;
  expect(emptyDialog).not.toBeNull();
  expect(emptyDialog.textContent).toContain('Empty');
  await act(async () => {
    emptyBadge.click();
  });

  const port = createPort();
  await renderView({ artifacts: port });

  expect(port.changedSince).toHaveBeenCalledTimes(1);
  const sinceArg = (port.changedSince as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as number;
  expect(sinceArg).toBeGreaterThan(1_700_000_000);

  const strip = host.querySelector('[role="status"]')!;
  const badge = strip.querySelector<HTMLButtonElement>('button[aria-label="2 artifacts"]')!;
  expect(badge).not.toBeNull();
  expect(badge.textContent).toContain('2');
  expect(document.body.querySelector('[role="dialog"][aria-label="Session artifacts"]')).toBeNull();

  await act(async () => {
    badge.click();
  });

  const dialog = document.body.querySelector('[role="dialog"][aria-label="Session artifacts"]')!;
  expect(dialog).not.toBeNull();
  expect(dialog.textContent).toContain('Page QA');
  expect(dialog.textContent).toContain('Draft');
  expect(dialog.textContent).toContain('Benchmarks');
  expect(dialog.textContent).toContain('Saved');

  const buttons = [...dialog.querySelectorAll('button')];
  const openButtons = buttons.filter((el) => el.textContent === 'Open');
  expect(openButtons).toHaveLength(2);

  await act(async () => {
    openButtons[1]!.click();
  });
  expect(port.open).toHaveBeenCalledWith(savedArtifact);
  expect(document.body.querySelector('[role="dialog"][aria-label="Session artifacts"]')).toBeNull();
});

test('Save in the terminal artifacts popover publishes the draft and refreshes the session list', async () => {
  let notifyChange!: () => void;
  const stop = vi.fn();
  const changedSince = vi
    .fn()
    .mockResolvedValueOnce([draftArtifact])
    .mockResolvedValueOnce([{ ...draftArtifact, draft: false }])
    .mockResolvedValueOnce([{ ...draftArtifact, draft: false }, savedArtifact]);
  const port = createPort({
    changedSince,
    subscribe: (listener) => {
      notifyChange = listener;
      return stop;
    },
  });

  await renderView({ artifacts: port });
  const badge = host.querySelector<HTMLButtonElement>('button[aria-label="1 artifact"]')!;
  await act(async () => {
    badge.click();
  });

  const dialog = document.body.querySelector('[role="dialog"][aria-label="Session artifacts"]')!;
  const saveButton = [...dialog.querySelectorAll('button')].find((el) => el.textContent === 'Save')!;
  await act(async () => {
    saveButton.click();
  });

  expect(port.save).toHaveBeenCalledWith(draftArtifact);
  expect(changedSince).toHaveBeenCalledTimes(2);
  expect(dialog.textContent).toContain('Saved');

  await act(async () => {
    notifyChange();
  });
  expect(changedSince).toHaveBeenCalledTimes(3);
  expect(host.querySelector('button[aria-label="2 artifacts"]')).not.toBeNull();
});

test('needs-name outcome surfaces in popover while save failure dispatches error toast', async () => {
  const toasts: string[] = [];
  const off = onToastDispatchedForTest((event) => toasts.push(event.body));
  const port = createPort({
    changedSince: vi.fn().mockResolvedValue([draftArtifact]),
    save: vi.fn().mockResolvedValueOnce('needs-name').mockRejectedValueOnce(new Error('disk')),
  });
  await renderView({ artifacts: port });

  const badge = host.querySelector<HTMLButtonElement>('button[aria-label="1 artifact"]')!;
  await act(async () => {
    badge.click();
  });

  const dialog = document.body.querySelector('[role="dialog"][aria-label="Session artifacts"]')!;
  const saveButton = [...dialog.querySelectorAll('button')].find((el) => el.textContent === 'Save')!;

  await act(async () => {
    saveButton.click();
  });
  expect(dialog.querySelector('p[role="status"]')?.textContent).toBe('Name it in the artifact tab to save.');

  await act(async () => {
    saveButton.click();
  });
  off();
  expect(dialog.querySelector('p[role="status"]')).toBeNull();
  expect(toasts).toContain('Could not save this artifact. Try again.');
});

const worker = { kind: 'worker' as const, workerId: 'w1', roleId: 'r', roleName: 'Reviewer', ptyId: null };

test('a finished worker with no process shows its result, not a queue to wait in', async () => {
  mockSessionState.mockReturnValue({ state: 'idle', outputBytes: 0, lastFailure: null });
  await renderView({ launch: worker, workerOutcome: { liveness: 'ready', failureCode: null, report: 'Checked every route.', reportSource: 'explicit', reportRevision: 1 } });
  expect(host.textContent).toContain('Checked every route.');
  expect(host.textContent).not.toContain('waiting in the queue');
});

test('a queued worker with no process yet still says it is waiting', async () => {
  mockSessionState.mockReturnValue({ state: 'idle', outputBytes: 0, lastFailure: null });
  await renderView({ launch: worker, workerOutcome: { liveness: 'queued', failureCode: null, report: null, reportSource: null, reportRevision: null } });
  expect(host.textContent).toContain('waiting in the queue');
});

test('plain shell spawn failure projects ErrorNotice toast with Try again without duplicate toast', async () => {
  const toasts: string[] = [];
  const off = onToastDispatchedForTest((event) => toasts.push(event.body));
  mockSessionState.mockReturnValue({ state: 'closed', outputBytes: 0, lastFailure: 'internal', generation: 1 });
  await renderView({ launch: { kind: 'shell' }, title: 'Terminal' });
  off();

  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(toasts).toEqual([]);
  expect(document.body.querySelector('[data-exec-toast]')?.textContent).toContain("Couldn't start terminal");
  const retryBtn = [...document.body.querySelectorAll('button')].find((el) => el.textContent === 'Try again')!;
  await act(async () => retryBtn.click());
  expect(mockRestart).toHaveBeenCalledWith('thread-1', 'slot-1');
});

test('worker failure status hides raw snake_case failure codes', async () => {
  mockSessionState.mockReturnValue({ state: 'closed', outputBytes: 64, lastFailure: 'worker_crashed' });
  await renderView({
    launch: { ...worker, ptyId: 'pty-1' },
    workerOutcome: { liveness: 'failed', failureCode: 'sandbox_pipe_broken', report: null, reportSource: null, reportRevision: null },
  });
  expect(host.textContent).toContain('Reviewer stopped unexpectedly.');
  expect(host.textContent).not.toContain('sandbox_pipe_broken');
});
