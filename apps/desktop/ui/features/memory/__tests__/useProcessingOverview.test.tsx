import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatProcessingState } from '../model/chat-processing.js';
import type { ProcessingStatus } from '../model/processing.js';
import { useProcessingOverview } from '../runtime/useProcessingOverview.js';

const mocks = vi.hoisted(() => ({
  getProcessingStatus: vi.fn(),
  processTrajectory: vi.fn(),
  skipTrajectory: vi.fn(),
  retryIndexJob: vi.fn(),
}));
vi.mock('../api/client.js', () => mocks);

function status(...states: ChatProcessingState[]): ProcessingStatus {
  return {
    chats: states.map((state, index) => ({
      native_session_id: `n${index}`, harness_id: 'codex',
      processing: { trajectory_id: `t${index}`, state, can_process: true, can_skip: false, new_activity: false },
    })),
    more_chats: 0, recent: [], background: [],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

type Handle = ReturnType<typeof useProcessingOverview>;
let handle: Handle;
let host: HTMLDivElement;
let root: Root;

function Probe({ projectId }: { projectId: string | null }) {
  handle = useProcessingOverview(projectId);
  const states = handle.status?.chats.map((item) => item.processing.state).join(',');
  return <output>{handle.loading ? 'loading' : handle.failed ? 'failed' : states || 'empty'}{handle.error ? ` error:${handle.error}` : ''}</output>;
}

const render = (projectId: string | null = null) => act(async () => root.render(<Probe projectId={projectId} />));
const advance = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  for (const mock of Object.values(mocks)) mock.mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe('useProcessingOverview', () => {
  it('loads once on arrival and says so while it waits', async () => {
    const pending = deferred<ProcessingStatus>();
    mocks.getProcessingStatus.mockReturnValue(pending.promise);
    await render();
    expect(host.textContent).toBe('loading');
    await act(async () => pending.resolve(status('waiting')));
    expect(host.textContent).toBe('waiting');
    expect(mocks.getProcessingStatus).toHaveBeenCalledExactlyOnceWith(null);
  });

  it('asks every two seconds while chats are moving and every ten when nothing is', async () => {
    mocks.getProcessingStatus.mockResolvedValue(status('processing'));
    await render();
    await advance(6_000);
    expect(mocks.getProcessingStatus).toHaveBeenCalledTimes(4);
    mocks.getProcessingStatus.mockReset();
    mocks.getProcessingStatus.mockResolvedValue(status('needs_you'));
    await advance(2_000);
    expect(host.textContent).toBe('needs_you');
    mocks.getProcessingStatus.mockClear();
    await advance(9_999);
    expect(mocks.getProcessingStatus).not.toHaveBeenCalled();
    await advance(1);
    expect(mocks.getProcessingStatus).toHaveBeenCalledTimes(1);
  });

  it('never shows an answer for another project, even when a poll for the old project finishes late', async () => {
    const oldPoll = deferred<ProcessingStatus>();
    const current = deferred<ProcessingStatus>();
    mocks.getProcessingStatus
      .mockResolvedValueOnce(status('needs_you'))
      .mockImplementation((projectId) => (projectId === 'old' ? oldPoll.promise : current.promise));
    await render('old');
    expect(host.textContent).toBe('needs_you');
    await advance(10_000);
    await render('current');
    await act(async () => current.resolve(status('done')));
    expect(host.textContent).toBe('done');
    await act(async () => oldPoll.resolve(status('waiting')));
    expect(host.textContent).toBe('done');
    mocks.getProcessingStatus.mockReturnValue(new Promise(() => undefined));
    await render('other');
    expect(host.textContent).toBe('loading');
  });

  it('offers a retry when the first load fails and keeps the last answer when a later one does', async () => {
    mocks.getProcessingStatus.mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce(status('waiting'));
    await render();
    expect(host.textContent).toBe('failed');
    await act(async () => handle.refresh());
    expect(host.textContent).toBe('waiting');
    mocks.getProcessingStatus.mockRejectedValue(new Error('down'));
    await advance(10_000);
    expect(host.textContent).toBe('waiting');
  });

  it.each([
    ['process', () => mocks.processTrajectory, (id: string) => handle.process(id)],
    ['skip', () => mocks.skipTrajectory, (id: string) => handle.skip(id)],
    ['retry a search update', () => mocks.retryIndexJob, (id: string) => handle.retryIndex(id)],
  ])('%s, then reads the new status straight away', async (_name, target, act_) => {
    mocks.getProcessingStatus.mockResolvedValueOnce(status('couldnt_finish')).mockResolvedValue(status('waiting'));
    target().mockResolvedValue(undefined);
    await render();
    await act(async () => act_('t0'));
    expect(target()).toHaveBeenCalledWith('t0');
    expect(host.textContent).toBe('waiting');
    expect(handle.pendingId).toBeNull();
  });

  it('keeps the list as it was and explains when an action fails', async () => {
    mocks.getProcessingStatus.mockResolvedValue(status('couldnt_finish'));
    mocks.processTrajectory.mockRejectedValue(new Error('private detail'));
    await render();
    await act(async () => handle.process('t0'));
    expect(host.textContent).toBe("couldnt_finish error:Couldn't start processing. Please try again.");
    expect(mocks.getProcessingStatus).toHaveBeenCalledTimes(1);
  });
});
