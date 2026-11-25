import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getMemory, updateMemory } from '../api/client.js';
import { MemoryDetailScreen } from '../screens/MemoryDetailScreen.js';
import type { MemoryRecord } from '../model/types.js';

vi.mock('../api/client.js', () => ({
  getMemory: vi.fn(),
  updateMemory: vi.fn(),
  submitMemoryFeedback: vi.fn(),
  archiveMemory: vi.fn(),
  restoreMemory: vi.fn(),
}));

let host: HTMLDivElement;
let root: Root;
const globalMemory: MemoryRecord = {
  id: 'global-memory', scope_kind: 'user_global', scope_id: null,
  title: 'Check lockfile', body: 'Run the lockfile check.', labels: [], refs: [],
  status: 'active', revision: 1, confirmed_count: 0, created_by: { kind: 'user' },
  helpful_count: 0, harmful_count: 0, created_at: 1, updated_at: 1,
};

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.mocked(getMemory).mockResolvedValue({ memory: globalMemory, evidence: [], events: [] });
  vi.mocked(updateMemory).mockResolvedValue({ ...globalMemory, scope_kind: 'project', scope_id: 'proj_selected' });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

it('uses the chosen project when changing a global memory to Project', async () => {
  await act(async () => root.render(<MemoryDetailScreen
    memoryId="global-memory"
    projectId="proj_selected"
    onBack={vi.fn()}
    onOpenTrajectory={vi.fn()}
  />));
  const edit = Array.from(host.querySelectorAll('button')).find((button) => button.textContent === 'Edit');
  await act(async () => edit?.click());
  const project = Array.from(host.querySelectorAll('[role="radio"]'))
    .find((button) => button.textContent === 'Project');
  await act(async () => (project as HTMLElement | undefined)?.click());
  const save = Array.from(host.querySelectorAll('button'))
    .find((button) => button.textContent?.includes('Save changes'));
  await act(async () => save?.click());
  expect(updateMemory).toHaveBeenCalledWith(expect.objectContaining({
    scope_kind: 'project', scope_id: 'proj_selected',
  }));
});

it('does not save a Project memory without choosing a project', async () => {
  await act(async () => root.render(<MemoryDetailScreen
    memoryId="global-memory"
    projects={[{ project_id: 'proj_a', display_name: 'App', memory_count: 0, candidate_count: 0, trajectory_count: 0, processing_count: 0 }]}
    onBack={vi.fn()}
    onOpenTrajectory={vi.fn()}
  />));
  await act(async () => Array.from(host.querySelectorAll('button')).find((button) => button.textContent === 'Edit')?.click());
  await act(async () => (Array.from(host.querySelectorAll('[role="radio"]'))
    .find((button) => button.textContent === 'Project') as HTMLElement | undefined)?.click());
  await act(async () => Array.from(host.querySelectorAll('button'))
    .find((button) => button.textContent?.includes('Save changes'))?.click());

  expect(updateMemory).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('Choose a project for this memory.');
});

it('shows the new project name after moving a memory to another project', async () => {
  const onScopeChanged = vi.fn();
  vi.mocked(updateMemory).mockResolvedValue({ ...globalMemory, scope_kind: 'project', scope_id: 'proj_other' });
  const projects = [
    { project_id: 'proj_selected', display_name: 'Original project', memory_count: 0, candidate_count: 0, trajectory_count: 0, processing_count: 0 },
    { project_id: 'proj_other', display_name: 'New project', memory_count: 0, candidate_count: 0, trajectory_count: 0, processing_count: 0 },
  ];
  await act(async () => root.render(<MemoryDetailScreen
    memoryId="global-memory"
    projectId="proj_selected"
    projectName="Original project"
    projects={projects}
    onBack={vi.fn()}
    onOpenTrajectory={vi.fn()}
    onScopeChanged={onScopeChanged}
  />));
  await act(async () => Array.from(host.querySelectorAll('button')).find((button) => button.textContent === 'Edit')?.click());
  await act(async () => (Array.from(host.querySelectorAll('[role="radio"]'))
    .find((button) => button.textContent === 'Project') as HTMLElement | undefined)?.click());
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')?.click());
  await act(async () => (Array.from(host.querySelectorAll('[role="option"]'))
    .find((option) => option.textContent === 'New project') as HTMLElement | undefined)?.click());
  await act(async () => Array.from(host.querySelectorAll('button'))
    .find((button) => button.textContent?.includes('Save changes'))?.click());

  expect(updateMemory).toHaveBeenCalledWith(expect.objectContaining({ scope_id: 'proj_other' }));
  expect(onScopeChanged).toHaveBeenCalledWith('proj_other');
  expect(host.textContent).toContain('New project');
});
