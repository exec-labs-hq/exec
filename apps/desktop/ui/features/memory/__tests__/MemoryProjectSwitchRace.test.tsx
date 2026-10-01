import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCandidateReview } from '../runtime/useCandidateReview.js';
import { useMemoryList } from '../runtime/useMemoryList.js';
import { useProcessing } from '../runtime/useProcessing.js';
import { useTrajectoryList } from '../runtime/useTrajectoryList.js';

const mocks = vi.hoisted(() => ({
  listMemories: vi.fn(),
  listCandidates: vi.fn(),
  listTrajectories: vi.fn(),
  getProcessingStatus: vi.fn(),
}));

vi.mock('../api/client.js', () => mocks);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

let host: HTMLDivElement;
let root: Root;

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

describe('Memory project-switch isolation', () => {
  it('hides loaded Memory rows immediately when the selected project changes', async () => {
    const current = deferred<unknown>();
    mocks.listMemories.mockImplementation(({ project_id }) => project_id === 'old'
      ? Promise.resolve({ memories: [{ id: 'old-memory' }], counts: { active: 1, archived: 0, all: 1 } })
      : current.promise);
    function Probe({ projectId }: { projectId: string }) {
      const result = useMemoryList({ activeProjectId: projectId });
      return <output>{result.loading ? 'loading:' : ''}{result.memories.map((memory) => memory.id).join(',')}</output>;
    }
    await act(async () => root.render(<Probe projectId="old" />));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(host.textContent).toBe('old-memory');
    await act(async () => root.render(<Probe projectId="current" />));
    expect(host.textContent).toBe('loading:');
  });

  it('never renders an old Memory response after the new project resolves', async () => {
    const old = deferred<unknown>();
    const current = deferred<unknown>();
    mocks.listMemories.mockImplementation(({ project_id }) => (project_id === 'old' ? old.promise : current.promise));
    function Probe({ projectId }: { projectId: string }) {
      const result = useMemoryList({ activeProjectId: projectId });
      return <output>{result.memories.map((memory) => memory.id).join(',')}</output>;
    }
    await act(async () => root.render(<Probe projectId="old" />));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    await act(async () => root.render(<Probe projectId="current" />));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    await act(async () => current.resolve({ memories: [{ id: 'current-memory' }], counts: { active: 1, archived: 0, all: 1 } }));
    expect(host.textContent).toBe('current-memory');
    await act(async () => old.resolve({ memories: [{ id: 'old-memory' }], counts: { active: 1, archived: 0, all: 1 } }));
    expect(host.textContent).toBe('current-memory');
  });

  it('never renders an old Review response after the new project resolves', async () => {
    const old = deferred<unknown>();
    const current = deferred<unknown>();
    mocks.listCandidates.mockImplementation(({ project_id }) => (project_id === 'old' ? old.promise : current.promise));
    function Probe({ projectId }: { projectId: string }) {
      const result = useCandidateReview({ projectId });
      return <output>{result.candidates.map((candidate) => candidate.id).join(',')}</output>;
    }
    await act(async () => root.render(<Probe projectId="old" />));
    await act(async () => root.render(<Probe projectId="current" />));
    await act(async () => current.resolve({ candidates: [{ id: 'current-candidate' }] }));
    expect(host.textContent).toBe('current-candidate');
    await act(async () => old.resolve({ candidates: [{ id: 'old-candidate' }] }));
    expect(host.textContent).toBe('current-candidate');
  });

  it('never renders an old Trajectories response after the new project resolves', async () => {
    const old = deferred<unknown>();
    const current = deferred<unknown>();
    mocks.listTrajectories.mockImplementation(({ project_id }) => (project_id === 'old' ? old.promise : current.promise));
    function Probe({ projectId }: { projectId: string }) {
      const result = useTrajectoryList({ activeProjectId: projectId });
      return <output>{result.trajectories.map((trajectory) => trajectory.id).join(',')}</output>;
    }
    await act(async () => root.render(<Probe projectId="old" />));
    await act(async () => root.render(<Probe projectId="current" />));
    await act(async () => current.resolve({ trajectories: [{ id: 'current-trajectory', started_at: 1 }], next_cursor: null }));
    expect(host.textContent).toBe('current-trajectory');
    await act(async () => old.resolve({ trajectories: [{ id: 'old-trajectory', started_at: 1 }], next_cursor: null }));
    expect(host.textContent).toBe('current-trajectory');
  });

  it('never renders an old Processing response after the new project resolves', async () => {
    const old = deferred<unknown>();
    const current = deferred<unknown>();
    mocks.getProcessingStatus.mockImplementation((projectId) => (projectId === 'old' ? old.promise : current.promise));
    function Probe({ projectId }: { projectId: string }) {
      const result = useProcessing({ projectId, enabled: true, isOpen: false });
      return <output>{result.status?.items.map((item) => item.id).join(',') ?? ''}</output>;
    }
    const status = (id: string) => ({ items: [{ id, state: 'queued' }], recent: [], counts: { running: 0, queued: 1, blocked: 0, failed: 0 } });
    await act(async () => root.render(<Probe projectId="old" />));
    await act(async () => root.render(<Probe projectId="current" />));
    await act(async () => current.resolve(status('current-job')));
    expect(host.textContent).toBe('current-job');
    await act(async () => old.resolve(status('old-job')));
    expect(host.textContent).toBe('current-job');
  });
});
