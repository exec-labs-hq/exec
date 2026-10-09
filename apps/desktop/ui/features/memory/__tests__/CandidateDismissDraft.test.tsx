import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getCandidate } from '../api/client.js';
import type { CandidateDetail, ProjectSummary } from '../model/types.js';
import { CandidateDetailScreen } from '../screens/CandidateDetailScreen.js';

vi.mock('../api/client.js', () => ({ getCandidate: vi.fn(), getMemory: vi.fn(), restoreMemory: vi.fn() }));

const detail: CandidateDetail = {
  candidate: { id: 'candidate-1', title: 'Check the lockfile', body: 'Check the lockfile before release.',
    scope_kind: 'project', scope_id: 'project-a', labels: [], refs: [], status: 'pending',
    origin: 'scan', confidence_level: 'high', relation: 'new', confidence: 1, created_at: 100 },
  evidence: [],
};
const projects: ProjectSummary[] = ['Alpha', 'Beta'].map((display_name, index) => ({
  project_id: index === 0 ? 'project-a' : 'project-b', display_name,
  memory_count: 0, candidate_count: 0, trajectory_count: 0, processing_count: 0,
}));
let host: HTMLDivElement;
let root: Root;
const onDismiss = vi.fn();
const onBack = vi.fn();

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.mocked(getCandidate).mockResolvedValue(detail);
  onDismiss.mockResolvedValue(undefined);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});
async function show() {
  await act(async () => root.render(<CandidateDetailScreen candidateId="candidate-1" projectId="project-a"
    projects={projects} onApprove={vi.fn()} onDismiss={onDismiss} onBack={onBack} />));
}
async function button(label: string) {
  const target = [...host.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent === label);
  expect(target).toBeDefined();
  await act(async () => target!.click());
}
async function project(name: string) {
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]')!.click());
  const option = [...host.querySelectorAll<HTMLElement>('[role="option"]')].find((item) => item.textContent === name);
  expect(option).toBeDefined();
  await act(async () => option!.click());
}

it('asks before dismissing a changed project and keeps the selection when reviewing continues', async () => {
  await show();
  await project('Beta');
  await button('Dismiss');
  expect(host.querySelector('dialog[open]')).not.toBeNull();
  expect(host.textContent).toContain('Your edits will be discarded.');
  expect(onDismiss).not.toHaveBeenCalled();
  expect(onBack).not.toHaveBeenCalled();
  await button('Keep reviewing');
  expect(host.querySelector('dialog[open]')).toBeNull();
  expect(host.querySelector('[aria-haspopup="listbox"]')?.textContent).toContain('Beta');
  await button('Dismiss');
  await button('Dismiss suggested lesson');
  expect(onDismiss).toHaveBeenCalledExactlyOnceWith('candidate-1');
  expect(onBack).toHaveBeenCalledOnce();
});

it('dismisses without a discard warning when the original project is restored', async () => {
  await show();
  await project('Beta');
  await project('Alpha');
  await button('Dismiss');
  expect(host.querySelector('dialog[open]')).toBeNull();
  expect(onDismiss).toHaveBeenCalledExactlyOnceWith('candidate-1');
});

it('ignores a dormant project selection after returning to the original across-project scope', async () => {
  vi.mocked(getCandidate).mockResolvedValue({ ...detail,
    candidate: { ...detail.candidate, scope_kind: 'user_global', scope_id: null } });
  await show();
  const scope = async (label: string) => act(async () => {
    [...host.querySelectorAll<HTMLElement>('[role="radio"]')].find((item) => item.textContent === label)!.click();
  });
  await scope('Project');
  await project('Beta');
  await scope('Across projects');
  await button('Dismiss');
  expect(host.querySelector('dialog[open]')).toBeNull();
  expect(onDismiss).toHaveBeenCalledExactlyOnceWith('candidate-1');
});
