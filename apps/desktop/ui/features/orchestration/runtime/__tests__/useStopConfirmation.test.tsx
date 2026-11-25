import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { StopPreview, WorkerView } from '../../model/contracts.js';
import { useStopConfirmation } from '../useStopConfirmation.js';

const mocks = vi.hoisted(() => ({
  preview: vi.fn(),
  stopScope: vi.fn(),
}));

vi.mock('../../api/workers.js', () => ({
  orchestrationStopPreview: mocks.preview,
  orchestrationStopScope: mocks.stopScope,
}));

const worker: WorkerView = {
  id: 'worker-1',
  parentWorkerId: 'root-1',
  role: 'worker',
  headline: null,
  roleId: 'researcher',
  roleName: 'Researcher',
  planner: false,
  title: 'Research worker',
  mutationCapability: 'read_only',
  liveness: 'working',
  generation: 1,
  interfaceMode: 'managed',
  harnessId: 'codex',
  modelId: null,
  conversationId: 'conversation-1',
  lastActivity: null,
  latestReport: null,
  lastEventAtMs: 0,
  startedAtMs: 0,
  endedAtMs: null,
  mayHaveMutated: false,
  failureCode: null,
  holdsWriteLease: false,
};

const preview: StopPreview = {
  runId: 'run-1',
  workerId: worker.id,
  targetKind: 'leaf_worker',
  scope: 'worker',
  activeTargetCount: 1,
  activeDescendantCount: 0,
  mayHavePartialChanges: true,
  treeVersion: 'tree-v1',
};

function HookHarness({ refresh, target = worker }: { refresh: () => Promise<void>; target?: WorkerView }): React.JSX.Element {
  const stop = useStopConfirmation(refresh);
  return (
    <>
      <button type="button" onClick={() => { void stop.requestStop(target); }}>Request stop</button>
      <button type="button" onClick={() => { void stop.confirmStop(); }}>Confirm stop</button>
      <output>{stop.dialog?.preview.treeVersion ?? 'no preview'}</output>
      <span data-error>{stop.dialog?.error ?? ''}</span>
    </>
  );
}

describe('useStopConfirmation', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    mocks.preview.mockResolvedValue(preview);
    mocks.stopScope.mockResolvedValue({ operation: {}, created: true });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.clearAllMocks();
  });

  it('only previews on the first click and sends the version-fenced stop after explicit confirmation', async () => {
    const refresh = vi.fn().mockResolvedValue(undefined);
    await act(async () => {
      root.render(<HookHarness refresh={refresh} />);
    });

    await act(async () => {
      (host.querySelectorAll('button')[0] as HTMLButtonElement).click();
    });

    expect(mocks.preview).toHaveBeenCalledWith('worker-1');
    expect(mocks.stopScope).not.toHaveBeenCalled();
    expect(host.querySelector('output')?.textContent).toBe('tree-v1');

    await act(async () => {
      (host.querySelectorAll('button')[1] as HTMLButtonElement).click();
    });

    expect(mocks.stopScope).toHaveBeenCalledWith('worker-1', 'tree-v1');
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('confirms a promoted queued item by the canonical worker id after a stale re-preview', async () => {
    const refresh = vi.fn().mockResolvedValue(undefined);
    const queued = { ...worker, id: 'queued_w_q1', liveness: 'queued' } as WorkerView;
    mocks.preview
      .mockResolvedValueOnce({ ...preview, workerId: 'queued_w_q1', treeVersion: 'tree-queued' })
      .mockResolvedValueOnce({ ...preview, workerId: 'w_q1', treeVersion: 'tree-running' });
    mocks.stopScope.mockRejectedValueOnce({ code: 'stop_operation_stale' });
    await act(async () => {
      root.render(<HookHarness refresh={refresh} target={queued} />);
    });
    const click = async (index: number) => {
      await act(async () => {
        (host.querySelectorAll('button')[index] as HTMLButtonElement).click();
      });
    };
    await click(0);
    await click(1);
    expect(mocks.stopScope).toHaveBeenLastCalledWith('queued_w_q1', 'tree-queued');
    expect(host.querySelector('output')?.textContent).toBe('tree-running');
    await click(1);
    expect(mocks.stopScope).toHaveBeenLastCalledWith('w_q1', 'tree-running');
  });

  it('never leaks raw error.message on stop failure', async () => {
    const refresh = vi.fn().mockResolvedValue(undefined);
    mocks.stopScope.mockRejectedValueOnce({ code: 'internal_error', message: 'IPC transport rejected SIGTERM', retryable: true });
    await act(async () => {
      root.render(<HookHarness refresh={refresh} />);
    });
    await act(async () => {
      (host.querySelectorAll('button')[0] as HTMLButtonElement).click();
    });
    await act(async () => {
      (host.querySelectorAll('button')[1] as HTMLButtonElement).click();
    });
    const renderedError = host.querySelector('[data-error]')?.textContent ?? '';
    expect(renderedError).toBe('The work could not be stopped. Review the current work and try again if it is still active.');
    expect(renderedError).not.toContain('IPC');
  });
});
