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

function HookHarness({ refresh }: { refresh: () => Promise<void> }): React.JSX.Element {
  const stop = useStopConfirmation(refresh);
  return (
    <>
      <button type="button" onClick={() => { void stop.requestStop(worker); }}>Request stop</button>
      <button type="button" onClick={() => { void stop.confirmStop(); }}>Confirm stop</button>
      <output>{stop.dialog?.preview.treeVersion ?? 'no preview'}</output>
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
});
