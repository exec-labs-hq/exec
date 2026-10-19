import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemorySearchScreen } from '../screens/MemorySearchScreen.js';
import type { MemoryRecord, ProjectSummary } from '../model/types.js';

const api = vi.hoisted(() => ({ listMemories: vi.fn(), createMemory: vi.fn(), archiveMemory: vi.fn(), restoreMemory: vi.fn() }));
vi.mock('../api/client.js', () => api);
const note = (id: string, scope: MemoryRecord['scope_kind']): MemoryRecord => ({
  id, scope_kind: scope, scope_id: scope === 'project' ? 'proj_qa' : null,
  title: `${scope} lesson`, body: 'A saved lesson.', labels: [], applies_when: null, refs: [],
  status: 'active', revision: 1, confirmed_count: 0, archived_at: null, superseded_by: null,
  created_by: { kind: 'agent', harness_id: 'codex' }, helpful_count: 0, harmful_count: 0,
  created_at: 1791478534, updated_at: 1791478534, last_used_at: null,
});
const project: ProjectSummary = { project_id: 'proj_qa', display_name: 'QA repository',
  memory_count: 1, candidate_count: 0, trajectory_count: 0, processing_count: 0 };
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  api.listMemories.mockResolvedValue({ memories: [note('personal', 'user_global'), note('project', 'project')],
    counts: { active: 2, archived: 0, all: 2 } });
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.clearAllMocks(); });
function section(title: string) {
  return [...host.querySelectorAll('section')].find(section => section.querySelector('h2')?.textContent === title);
}
it.each([null, 'proj_qa'])('keeps personal lessons in their own group with project selection %s', async projectId => {
  const onOpen = vi.fn();
  await act(async () => root.render(<MemorySearchScreen activeProjectId={projectId} activeProjectName="QA repository"
    projects={[project]} onOpenMemory={onOpen} />));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
  expect(api.listMemories).toHaveBeenCalledWith(expect.objectContaining({ project_id: projectId }));
  const personal = section('Across projects');
  const selected = section('QA repository');
  expect(personal).toBeDefined(); expect(selected).toBeDefined();
  expect(personal?.textContent).toContain('user_global lesson');
  expect(personal?.textContent).not.toContain('project lesson');
  expect(selected?.textContent).toContain('project lesson');
  expect(selected?.textContent).not.toContain('user_global lesson');
  expect(personal?.firstElementChild?.textContent).toBe('Across projects1');
  expect(selected?.firstElementChild?.textContent).toBe('QA repository1');
  const personalRowButton = [...(personal?.querySelectorAll<HTMLButtonElement>('button') ?? [])]
    .find(button => button.textContent?.includes('user_global lesson'));
  const selectedRowButton = [...(selected?.querySelectorAll<HTMLButtonElement>('button') ?? [])]
    .find(button => button.textContent?.includes('project lesson'));
  await act(async () => personalRowButton?.click());
  expect(onOpen).toHaveBeenLastCalledWith('personal', null);
  await act(async () => selectedRowButton?.click());
  expect(onOpen).toHaveBeenLastCalledWith('project', 'proj_qa');
});
