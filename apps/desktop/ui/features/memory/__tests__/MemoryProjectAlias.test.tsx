import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ProjectSwitcher } from '../components/ProjectSwitcher.js';
import { useMemoryProject } from '../runtime/useMemoryProject.js';

const mocks = vi.hoisted(() => ({ listProjects: vi.fn() }));
vi.mock('../api/client.js', () => mocks);
const path = '/owned/qa project';
const canonical = 'proj_c736ae5bcdd4a834';
const repositoryId = '6f996eac-4203-4596-b33f-66ca8e123520';
const summary = { project_id: canonical, display_name: 'QA project', memory_count: 1,
  candidate_count: 0, trajectory_count: 0, processing_count: 0, scope_aliases: [path, repositoryId] };
let host: HTMLDivElement;
let root: Root;

function Probe() {
  const project = useMemoryProject({ userId: 'owner', activeProjectId: path });
  return <><output>{project.projectId}</output><ProjectSwitcher projects={project.projects}
    projectId={project.projectId} activeProjectId={path} activeProjectName="QA project"
    onChange={project.selectProject} /></>;
}
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.localStorage.clear();
  mocks.listProjects.mockReset().mockResolvedValue([summary]);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  window.localStorage.clear();
});
it('selects the canonical scope for the active repository and renders one project option', async () => {
  await act(async () => root.render(<Probe />));
  expect(host.querySelector('output')?.textContent).toBe(canonical);
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')?.click());
  const options = [...host.querySelectorAll('[role="option"]')].filter(item => item.textContent === 'QA project');
  expect(options).toHaveLength(1);
  expect(options[0]?.getAttribute('aria-selected')).toBe('true');
});
it.each([path, repositoryId])('maps a saved repository alias %s to its canonical project', async alias => {
  window.localStorage.setItem('exec.memory.project-selection.v1:owner', `project:${alias}`);
  await act(async () => root.render(<Probe />));
  expect(host.querySelector('output')?.textContent).toBe(canonical);
});
it('preserves an explicit All projects preference', async () => {
  window.localStorage.setItem('exec.memory.project-selection.v1:owner', 'all');
  await act(async () => root.render(<Probe />));
  expect(host.querySelector('output')?.textContent).toBe('');
});
it('does not merge independent projects merely because their names match', async () => {
  mocks.listProjects.mockResolvedValue([summary, { ...summary, project_id: 'proj_aabb', scope_aliases: [] }]);
  await act(async () => root.render(<Probe />));
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')?.click());
  expect(host.querySelectorAll('[role="option"]')).toHaveLength(3);
});
