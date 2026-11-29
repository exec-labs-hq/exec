import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SshHostSummary } from '../../../platform/tauri/hosts.js';
import * as memoryClient from '../api/client.js';
import { MemoryListToolbar } from '../components/MemoryListToolbar.js';
import { MemoryNewProjectModal } from '../components/MemoryNewProjectModal.js';
import { ProjectSwitcher } from '../components/ProjectSwitcher.js';
import { noteLocation } from '../model/note-location.js';
import { projectDisplayPath, projectIdDetail, projectLabels } from '../model/project-labels.js';
import type { ProjectSummary } from '../model/types.js';

const REMOTE_HOST_ID = 'ssh_0123456789abcdef';

const mocks = vi.hoisted(() => ({
  invokeFinite: vi.fn(),
  hosts: [] as SshHostSummary[],
}));

vi.mock('../../../platform/tauri/client.js', () => ({
  HOST_UNRESPONSIVE_CODE: 'host_unresponsive',
  invokeFinite: (cmd: string, args?: unknown) => mocks.invokeFinite(cmd, args),
}));

vi.mock('../../../platform/tauri/events.js', () => ({
  on: () => Promise.resolve(() => undefined),
}));

vi.mock('../../hosts/public.js', () => ({
  RunOnSelector: ({ value, onChange }: { value: string; onChange: (next: string) => void }) =>
    createElement(
      'select',
      {
        'aria-label': 'Run on',
        'data-testid': 'memory-run-on',
        value,
        onChange: (event: Event) => onChange((event.target as HTMLSelectElement).value),
      },
      createElement('option', { value: 'local' }, 'This Mac'),
      createElement('option', { value: REMOTE_HOST_ID }, 'Ubuntu Devbox'),
    ),
  HostStatusBadge: ({ hostId }: { hostId: string }) =>
    createElement('span', { 'data-testid': `memory-host-badge-${hostId}` }, 'SSH'),
  ConnectSshHostModal: () => null,
  RemoteFolderBrowserModal: ({ open, onSelect }: { open: boolean; onSelect: (path: string) => void }) =>
    open
      ? createElement(
          'button',
          {
            type: 'button',
            'data-testid': 'pick-remote-dir',
            onClick: () => onSelect(`/__exec_ssh__/${REMOTE_HOST_ID}/home/ubuntu/projects`),
          },
          'Select remote folder',
        )
      : null,
}));
function makeConnectedHost(): SshHostSummary {
  return {
    id: REMOTE_HOST_ID, label: 'Ubuntu Devbox', hostname: '10.0.0.99', username: 'ubuntu',
    port: 22, authMethod: 'agent', defaultProjectsDir: '/home/ubuntu/projects', state: 'connected',
  };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.hosts = [makeConnectedHost()];
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  await act(async () => root.unmount());
  container.remove();
  document.body.querySelectorAll('dialog').forEach((dialog) => dialog.remove());
  vi.clearAllMocks();
});

describe('SSH Memory projects, path formatting, and MemoryNewProjectModal', () => {
  it('formats host-qualified remote paths cleanly in project-labels and note-location without leaking __exec_ssh__', () => {
    const virtualRepo = `/__exec_ssh__/${REMOTE_HOST_ID}/home/ubuntu/repo`;
    expect(projectDisplayPath(virtualRepo)).toBe('/home/ubuntu/repo');
    expect(projectIdDetail(virtualRepo)).toBe('/home/ubuntu/repo');
    expect(projectIdDetail(virtualRepo)).not.toContain('__exec_ssh__');

    const summaries: ProjectSummary[] = [
      { project_id: '/Users/alice/work/repo', display_name: 'repo', memory_count: 2, candidate_count: 0, trajectory_count: 0, processing_count: 0 },
      { project_id: virtualRepo, display_name: 'repo', memory_count: 5, candidate_count: 1, trajectory_count: 2, processing_count: 0 },
    ];
    const labels = projectLabels(summaries);
    expect(labels.get(virtualRepo)?.detail).toBe('/home/ubuntu/repo');

    expect(noteLocation(virtualRepo)).toEqual({
      file: '/home/ubuntu/repo',
      checkout: null,
    });
    expect(noteLocation(`${virtualRepo}/.exec/memory/architecture-1234.md`)).toEqual({
      file: '.exec/memory/architecture-1234.md',
      checkout: 'repo',
    });
  });

  it('aggregates listProjects across This Mac and connected SSH hosts with qualified virtual paths', async () => {
    mocks.invokeFinite.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'memory_project_list') {
        return [{ project_id: '/Users/alice/local-app', display_name: 'local-app', memory_count: 3, candidate_count: 0, trajectory_count: 1, processing_count: 0 }];
      }
      if (cmd === 'ssh_hosts_list') return { revision: 1, hosts: mocks.hosts };
      if (cmd === 'ssh_host_invoke' && args?.operation === 'memory_project_list') {
        return [{ project_id: '/home/ubuntu/repo', display_name: 'remote-repo', memory_count: 7, candidate_count: 2, trajectory_count: 4, processing_count: 0 }];
      }
      return {};
    });

    const projects = await memoryClient.listProjects();
    expect(projects).toHaveLength(2);
    expect(projects[1]).toEqual({
      project_id: `/__exec_ssh__/${REMOTE_HOST_ID}/home/ubuntu/repo`,
      display_name: 'remote-repo',
      memory_count: 7,
      candidate_count: 2,
      trajectory_count: 4,
      processing_count: 0,
    });

    mocks.invokeFinite.mockResolvedValueOnce({ memories: [], counts: { active: 0, archived: 0, all: 0 } });
    await memoryClient.listMemories({ project_id: projects[1]!.project_id });
    expect(mocks.invokeFinite).toHaveBeenLastCalledWith('ssh_host_invoke', {
      host_id: REMOTE_HOST_ID,
      operation: 'memory_list',
      payload: { project_id: `/__exec_ssh__/${REMOTE_HOST_ID}/home/ubuntu/repo` },
    });
  });

  it('renders HostStatusBadge in ProjectSwitcher and creates a remote project via MemoryNewProjectModal', async () => {
    const remoteProject: ProjectSummary = {
      project_id: `/__exec_ssh__/${REMOTE_HOST_ID}/home/ubuntu/repo`,
      display_name: 'remote-repo',
      memory_count: 4,
      candidate_count: 0,
      trajectory_count: 0,
      processing_count: 0,
    };

    await act(async () => {
      root.render(
        createElement(ProjectSwitcher, {
          projects: [remoteProject],
          projectId: remoteProject.project_id,
          onChange: vi.fn(),
        }),
      );
    });
    expect(container.querySelector(`[data-testid="memory-host-badge-${REMOTE_HOST_ID}"]`)).not.toBeNull();

    const onCreated = vi.fn();
    mocks.invokeFinite.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'ssh_hosts_list') return { revision: 1, hosts: mocks.hosts };
      if (cmd === 'get_local_hostname') return 'Mac';
      if (cmd === 'memory_project_list') return [];
      if (cmd === 'ssh_host_invoke' && args?.operation === 'start_scaffold') {
        return {
          id: 'op-1', kind: 'scaffold_repository', state: 'succeeded', phase: 'complete', message: 'Created',
          startedAtMs: 1, lastProgressAtMs: 2,
          result: { id: 'repo-new', name: 'ml-trainer', path: '/home/ubuntu/projects/ml-trainer', baseBranch: 'main', origin: 'local', color: '', createdAt: 1, updatedAt: 1 },
        };
      }
      if (cmd === 'ssh_host_invoke' && args?.operation === 'memory_project_list') return [];
      return {};
    });

    await act(async () => {
      root.render(
        createElement(MemoryListToolbar, {
          query: '',
          onQueryChange: vi.fn(),
          status: 'active',
          onStatusChange: vi.fn(),
          onProjectCreated: onCreated,
        }),
      );
    });
    expect(container.textContent).toContain('New project');

    await act(async () => {
      root.render(
        createElement(MemoryNewProjectModal, {
          open: true,
          onClose: vi.fn(),
          onCreated,
        }),
      );
    });

    const hostSelect = document.body.querySelector<HTMLSelectElement>('[data-testid="memory-run-on"]')!;
    await act(async () => {
      hostSelect.value = REMOTE_HOST_ID;
      hostSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });

    const nameInput = document.body.querySelector<HTMLInputElement>('#memory-new-project-name')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(nameInput, 'ml-trainer');
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const createBtn = [...document.body.querySelectorAll('button')].find(
      (btn) => btn.textContent?.includes('Create project'),
    )!;
    await act(async () => createBtn.click());

    expect(onCreated).toHaveBeenCalledWith(
      expect.objectContaining({
        project_id: `/__exec_ssh__/${REMOTE_HOST_ID}/home/ubuntu/projects/ml-trainer`,
        display_name: 'ml-trainer',
      }),
    );
  });
});
