import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryWriteConflict } from '../api/checkedWrite.js';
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
    labels: [], refs: [], status: 'pending', origin: 'scan', confidence_level: 'high', confidence: 1,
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
  it('pins approval to the displayed target and retains the draft on a conflict', async () => {
    const readRef = { read_token: 'checkout-a', revision: 4, content_hash: 'displayed-digest' };
    vi.mocked(getCandidate).mockResolvedValueOnce({ ...detail,
      candidate: { ...detail.candidate, relation: 'replaces', target_memory_id: 'memory-1' } });
    vi.mocked(getMemory).mockResolvedValue({ memory: {
      id: 'memory-1', scope_kind: 'project', scope_id: 'project-1', title: 'Displayed target',
      body: 'Original checkout content', labels: [], refs: [], status: 'active', revision: 4,
      confirmed_count: 0, created_by: { kind: 'user' }, helpful_count: 0, harmful_count: 0,
      created_at: 1, updated_at: 1, read_ref: readRef,
    }, evidence: [], events: [] });
    const onApprove = vi.fn().mockRejectedValue(new MemoryWriteConflict());
    const onBack = vi.fn();
    await act(async () => root.render(<CandidateDetailScreen candidateId="candidate-1"
      onApprove={onApprove} onDismiss={vi.fn()} onBack={onBack} />));
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Edit title"]')!.click());
    const input = host.querySelector<HTMLInputElement>('#candidate-title')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'Edited suggestion');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => Array.from(host.querySelectorAll('button'))
      .find((button) => button.textContent?.includes('Replace memory'))?.click());
    expect(onApprove).toHaveBeenCalledWith('candidate-1', expect.objectContaining({
      title: 'Edited suggestion', read_ref: readRef, operation_id: expect.any(String),
    }));
    expect(host.querySelector<HTMLInputElement>('#candidate-title')?.value).toBe('Edited suggestion');
    expect(document.body.textContent).toContain('This memory changed. Your draft is kept. Read it again before saving.');
    expect(getMemory).toHaveBeenCalledTimes(1); expect(onBack).not.toHaveBeenCalled();
    const approve = () => Array.from(host.querySelectorAll('button')).find((button) => button.textContent?.includes('Replace memory'));
    expect(approve()?.disabled).toBe(true);
    const original = await vi.mocked(getMemory).mock.results[0]!.value;
    const freshRef = { ...readRef, revision: 5, read_token: 'latest-token', content_hash: 'latest-digest' };
    vi.mocked(getMemory).mockResolvedValue({ ...original, memory: { ...original.memory, body: 'Fresh comparison content', read_ref: freshRef } });
    await act(async () => Array.from(document.body.querySelectorAll('button')).find((button) => button.textContent?.includes('Read latest memory'))?.click());
    expect(host.querySelector<HTMLInputElement>('#candidate-title')?.value).toBe('Edited suggestion');
    expect(host.textContent).toContain('Fresh comparison content');
    expect(onApprove).toHaveBeenCalledTimes(1);
    await act(async () => approve()?.click());
    expect(onApprove).toHaveBeenLastCalledWith('candidate-1', expect.objectContaining({ title: 'Edited suggestion', read_ref: freshRef }));
  });
  it.each([
    { relation: 'new' as const, action: 'Create new memory', button: 'Approve memory', targetId: undefined },
    { relation: 'adds_detail' as const, action: 'Extend existing memory', button: 'Add to memory', targetId: 'memory-1' },
    { relation: 'replaces' as const, action: 'Replace existing memory', button: 'Replace memory', targetId: 'memory-1' },
  ])('shows the agent-selected $relation action without a choice control', async ({ relation, action, button, targetId }) => {
    vi.mocked(getCandidate).mockResolvedValueOnce({
      ...detail,
      candidate: { ...detail.candidate, relation, target_memory_id: targetId },
    });
    vi.mocked(getMemory).mockResolvedValue({
      memory: {
        id: 'memory-1', scope_kind: 'project', scope_id: 'project-1', title: 'Existing lockfile lesson',
        body: 'Run the lockfile check.', labels: [], refs: [], status: 'active', revision: 1,
        confirmed_count: 0, created_by: { kind: 'user' }, helpful_count: 0, harmful_count: 0,
        created_at: 1, updated_at: 1,
      },
      evidence: [], events: [],
    });
    const onApprove = vi.fn().mockResolvedValue(undefined);
    await act(async () => root.render(<CandidateDetailScreen
      candidateId="candidate-1" onApprove={onApprove} onDismiss={vi.fn()} onBack={vi.fn()}
    />));

    expect(host.textContent).toContain(action);
    expect(host.textContent).toContain(relation === 'new' ? 'Set automatically' : 'Agent selected');
    expect(host.textContent).not.toContain('Choose how to save');
    expect(host.textContent).not.toContain('Save separately');
    if (targetId) expect(host.textContent).toContain('Existing lockfile lesson');
    const approve = Array.from(host.querySelectorAll('button'))
      .find((item) => item.textContent?.includes(button));
    await act(async () => approve?.click());
    expect(onApprove).toHaveBeenCalledWith('candidate-1', expect.objectContaining({
      relation, target_memory_id: targetId,
    }));
  });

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

  it('keeps the draft visible and lets approval retry after a transient failure without leaking raw errors', async () => {
    const onApprove = vi.fn()
      .mockRejectedValueOnce(new Error('SQLITE_BUSY: database is locked'))
      .mockResolvedValueOnce(undefined);
    const onBack = vi.fn();
    await act(async () => {
      root.render(<CandidateDetailScreen candidateId="candidate-1" onApprove={onApprove} onDismiss={vi.fn()} onBack={onBack} />);
    });

    const approve = () => Array.from(host.querySelectorAll('button'))
      .find((button) => button.textContent?.includes('Approve memory'));
    await act(async () => approve()?.click());

    expect(document.body.textContent).toContain("Couldn't approve suggested lesson. Try again.");
    expect(document.body.textContent).not.toContain('SQLITE_BUSY');
    expect(host.querySelector('#candidate-title')).not.toBeNull();
    expect(approve()).toBeDefined();

    await act(async () => approve()?.click());
    expect(onApprove).toHaveBeenCalledTimes(2);
    expect(onBack).toHaveBeenCalledOnce();
  });

  it('surfaces targetLoadFailed with Try again when loading the existing memory fails', async () => {
    vi.mocked(getCandidate).mockResolvedValueOnce({
      ...detail,
      candidate: { ...detail.candidate, relation: 'replaces', target_memory_id: 'memory-1' },
    });
    vi.mocked(getMemory)
      .mockRejectedValueOnce(new Error('disk read error'))
      .mockResolvedValueOnce({
        memory: {
          id: 'memory-1', scope_kind: 'project', scope_id: 'project-1', title: 'Recovered target',
          body: 'Loaded after retry', labels: [], refs: [], status: 'active', revision: 1,
          confirmed_count: 0, created_by: { kind: 'user' }, helpful_count: 0, harmful_count: 0,
          created_at: 1, updated_at: 1,
        },
        evidence: [], events: [],
      });

    await act(async () => {
      root.render(<CandidateDetailScreen candidateId="candidate-1" onApprove={vi.fn()} onDismiss={vi.fn()} onBack={vi.fn()} />);
    });
    expect(document.body.textContent).toContain("Couldn't load existing memory");
    const tryAgain = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent === 'Try again');
    expect(tryAgain).toBeDefined();
    await act(async () => tryAgain?.click());
    expect(host.textContent).toContain('Loaded after retry');
  });
});
