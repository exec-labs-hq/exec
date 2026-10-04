import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getCandidate } from '../api/client.js';
import type { CandidateDetail, MemoryCandidateRecord } from '../model/types.js';
import { CandidateDetailScreen } from '../screens/CandidateDetailScreen.js';
import { CandidateReviewCard } from '../components/CandidateReviewCard.js';

vi.mock('../api/client.js', () => ({
  getCandidate: vi.fn(),
  getMemory: vi.fn(),
  restoreMemory: vi.fn(),
}));

let host: HTMLDivElement;
let root: Root;

const legacy: MemoryCandidateRecord = {
  id: 'cand-legacy', scope_kind: 'user_global', scope_id: null,
  title: 'User correction: No, still the same. It only works when I cl',
  body: 'Instruction: No, still the same. It only works when I click on the right edge.',
  labels: [], refs: [], status: 'pending', origin: 'legacy', confidence: 0.8, created_at: 100,
};

const scan: MemoryCandidateRecord = {
  id: 'cand-scan', scope_kind: 'project', scope_id: 'proj_a',
  title: 'Regenerate code after schema edits', body: 'Run npm run codegen after editing schema.json.',
  applies_when: 'editing schema.json',
  labels: [], refs: [], status: 'pending', origin: 'scan', confidence: 1, created_at: 100,
  writer_harness_id: 'codex', source_trajectory_id: 'traj_1', relation: 'new',
};

const evidence: CandidateDetail['evidence'] = [{
  id: 'ev1', candidate_id: 'cand-legacy', trajectory_id: 'traj_9', event_id: 'event_9',
  summary: 'Evidence reference', excerpt: 'No, still the same. It only works when I click on the right edge.',
  role: 'user', harness_id: 'antigravity', occurred_at: 1_790_000_000,
}];

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

async function renderDetail(detail: CandidateDetail, onOpenTrajectory = vi.fn()): Promise<void> {
  vi.mocked(getCandidate).mockResolvedValue(detail);
  await act(async () => root.render(<CandidateDetailScreen
    candidateId={detail.candidate.id}
    onApprove={vi.fn()}
    onDismiss={vi.fn()}
    onBack={vi.fn()}
    onOpenTrajectory={onOpenTrajectory}
  />));
}

it('labels an older quoted correction for rewrite and shows its source session', async () => {
  const onOpenTrajectory = vi.fn();
  await renderDetail({ candidate: legacy, evidence }, onOpenTrajectory);

  expect(host.textContent).toContain('Needs rewrite');
  expect(host.textContent).toContain('Create new memory');
  expect(host.textContent).toContain('Older suggestions default to a new memory.');
  expect(host.textContent).not.toContain('Agent selected');
  expect(host.textContent).toContain('quotes a correction');
  expect(host.textContent).not.toContain('This older suggestion is waiting for review');
  expect(host.textContent).toContain('Suggested for every project');
  expect(host.textContent).toContain('It only works when I click on the right edge.');
  expect(host.textContent).toContain('Antigravity');
  const open = Array.from(host.querySelectorAll('button')).find((button) => button.textContent === 'Open session');
  await act(async () => open?.click());
  expect(onOpenTrajectory).toHaveBeenCalledWith('traj_9');
});

it('explains a current suggestion with its writer and situation', async () => {
  await renderDetail({ candidate: scan, evidence: [] });

  expect(host.textContent).toContain('Drafted by Codex');
  expect(host.textContent).toContain('editing schema.json');
  expect(host.textContent).not.toContain('Needs rewrite');
  expect(host.textContent).not.toContain('How this relates');
});

it('flags weak suggestions in the review list', async () => {
  await act(async () => root.render(<CandidateReviewCard candidate={legacy} onClick={vi.fn()} />));
  expect(host.textContent).toContain('Needs rewrite');
  await act(async () => root.render(<CandidateReviewCard candidate={scan} onClick={vi.fn()} />));
  expect(host.textContent).not.toContain('Needs rewrite');
});
