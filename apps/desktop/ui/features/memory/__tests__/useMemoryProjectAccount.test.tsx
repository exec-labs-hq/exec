import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useMemoryProject } from '../runtime/useMemoryProject.js';

const mocks = vi.hoisted(() => ({ listProjects: vi.fn() }));
vi.mock('../api/client.js', () => mocks);

let host: HTMLDivElement;
let root: Root;

function Probe({ userId, activeProjectId }: { userId: string; activeProjectId: string }) {
  const project = useMemoryProject({ userId, activeProjectId });
  return (
    <div>
      <output>{project.projectId ?? 'all'}</output>
      <button type="button" onClick={() => project.selectProject('saved')}>Select saved</button>
    </div>
  );
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.localStorage.clear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  mocks.listProjects.mockReset().mockResolvedValue([]);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  window.localStorage.clear();
});

describe('Memory project preference account boundary', () => {
  it('does not apply another account\'s saved project and writes under this user', async () => {
    window.localStorage.setItem('exec.memory.project-selection.v1', 'project:old-account');
    await act(async () => root.render(<Probe userId="user-b" activeProjectId="current-project" />));
    expect(host.querySelector('output')?.textContent).toBe('current-project');
    await act(async () => host.querySelector('button')?.click());
    expect(window.localStorage.getItem('exec.memory.project-selection.v1:user-b')).toBe('project:saved');
    expect(window.localStorage.getItem('exec.memory.project-selection.v1')).toBe('project:old-account');
  });

  it('falls back when a saved project no longer exists for this user', async () => {
    window.localStorage.setItem('exec.memory.project-selection.v1:user-a', 'project:removed');
    await act(async () => root.render(<Probe userId="user-a" activeProjectId="current-project" />));
    expect(host.querySelector('output')?.textContent).toBe('current-project');
  });
});
