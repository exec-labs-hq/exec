import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getCandidate, getMemory } from '../api/client.js';
import type { CandidateDetail } from '../model/types.js';
import { CandidateDetailScreen } from '../screens/CandidateDetailScreen.js';

vi.mock('../api/client.js', () => ({
  getCandidate: vi.fn(),
  getMemory: vi.fn(),
  restoreMemory: vi.fn(),
}));

let host: HTMLDivElement;
let root: Root;

const detail: CandidateDetail = {
  candidate: {
    id: 'candidate-1', scope_kind: 'project', scope_id: 'project-1',
    title: 'Check lockfile', body: 'Run the lockfile check before release.',
    labels: [], refs: [], status: 'pending', origin: 'scan', confidence: 1,
    created_at: 100, relation: 'new',
  },
  evidence: [],
};

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.mocked(getCandidate).mockResolvedValue(detail);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

describe('CandidateDetailScreen action errors', () => {
  it('sends the selected project when a global suggestion becomes project-scoped', async () => {
    vi.mocked(getCandidate).mockResolvedValueOnce({
      ...detail,
      candidate: { ...detail.candidate, scope_kind: 'user_global', scope_id: null },
    });
    const onApprove = vi.fn().mockResolvedValue(undefined);
    await act(async () => root.render(<CandidateDetailScreen
      candidateId="candidate-1"
      projectId="proj_selected"
      onApprove={onApprove}
      onDismiss={vi.fn()}
      onBack={vi.fn()}
    />));
    const project = Array.from(host.querySelectorAll('[role="radio"]'))
      .find((button) => button.textContent === 'Project');
    await act(async () => (project as HTMLElement | undefined)?.click());
    const approve = Array.from(host.querySelectorAll('button'))
      .find((button) => button.textContent?.includes('Approve memory'));
    await act(async () => approve?.click());
    expect(onApprove).toHaveBeenCalledWith('candidate-1', expect.objectContaining({
      scope_kind: 'project', scope_id: 'proj_selected',
    }));
  });

  it('loads a project relation target using the candidate project scope', async () => {
    vi.mocked(getCandidate).mockResolvedValueOnce({
      ...detail,
      candidate: { ...detail.candidate, relation: 'adds_detail', target_memory_id: 'memory-1' },
    });
    vi.mocked(getMemory).mockResolvedValue({
      memory: {
        id: 'memory-1', scope_kind: 'project', scope_id: 'project-1', title: 'Check lockfile',
        body: 'Run the lockfile check.', labels: [], refs: [], status: 'active', revision: 1,
        confirmed_count: 0, created_by: { kind: 'user' }, helpful_count: 0, harmful_count: 0,
        created_at: 1, updated_at: 1,
      },
      evidence: [], events: [],
    });
    await act(async () => {
      root.render(<CandidateDetailScreen candidateId="candidate-1" onApprove={vi.fn()} onDismiss={vi.fn()} onBack={vi.fn()} />);
    });
    expect(getMemory).toHaveBeenCalledWith('memory-1', 'project-1');
  });

  it('keeps the draft visible and lets approval retry after a transient failure', async () => {
    const onApprove = vi.fn()
      .mockRejectedValueOnce(new Error('Could not save this lesson.'))
      .mockResolvedValueOnce(undefined);
    const onBack = vi.fn();
    await act(async () => {
      root.render(<CandidateDetailScreen candidateId="candidate-1" onApprove={onApprove} onDismiss={vi.fn()} onBack={onBack} />);
    });

    const approve = () => Array.from(host.querySelectorAll('button'))
      .find((button) => button.textContent?.includes('Approve memory'));
    await act(async () => approve()?.click());

    expect(host.textContent).toContain('Could not save this lesson.');
    expect(host.querySelector('#candidate-title')).not.toBeNull();
    expect(approve()).toBeDefined();

    await act(async () => approve()?.click());
    expect(onApprove).toHaveBeenCalledTimes(2);
    expect(onBack).toHaveBeenCalledOnce();
  });
});
