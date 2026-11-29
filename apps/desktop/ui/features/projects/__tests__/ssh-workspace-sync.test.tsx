import { act, useState, type Dispatch, type SetStateAction } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Repository, Thread, Workspace } from '../../../entities/workspace/model/workspace.js';
import type { SshHostsSnapshot } from '../../../platform/tauri/hosts.js';
import { useSshWorkspaceSync } from '../hooks/useSshWorkspaceSync.js';

const ports = vi.hoisted(() => ({
  invokeFinite: vi.fn<(command: string) => Promise<Workspace>>(),
  listSshHosts: vi.fn<() => Promise<SshHostsSnapshot>>(),
  onSshHostsChanged: vi.fn<(listener: () => void) => Promise<() => void>>(),
}));
vi.mock('../../../platform/tauri/client.js', () => ({ invokeFinite: ports.invokeFinite }));
vi.mock('../../../platform/tauri/hosts.js', () => ({
  listSshHosts: ports.listSshHosts,
  onSshHostsChanged: ports.onSshHostsChanged,
}));
vi.mock('../../../platform/tauri/runtime.js', () => ({ isBrowserPreview: false }));

const empty = { version: 1, repositories: [], threads: [] } satisfies Workspace;
const repository = (id: string, name = id): Repository => ({
  id, name, path: `/projects/${id}`, baseBranch: 'main', origin: 'local', createdAt: 1, updatedAt: 1,
});
const worktree = (id: string, repositoryId: string): Thread => ({
  id, repositoryId, title: id, branch: 'main', worktreePath: `/projects/${repositoryId}/${id}`,
  state: 'active', lastActive: 1, pinned: false, createdAt: 1, updatedAt: 1,
});

let changed: () => void;
let setWorkspace: Dispatch<SetStateAction<Workspace>>;
let latest: Workspace;
let hasConfiguredHosts: boolean;
let root: ReturnType<typeof createRoot>;

function Harness({ userId = 'owner', initial = empty }: { userId?: string | null; initial?: Workspace }) {
  const [workspace, setValue] = useState(initial);
  latest = workspace;
  setWorkspace = setValue;
  hasConfiguredHosts = useSshWorkspaceSync({ userId, workspace, setWorkspace: setValue }).hasConfiguredSshHosts;
  return null;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.resetAllMocks();
  ports.listSshHosts.mockResolvedValue({ revision: 1, hosts: [] });
  ports.onSshHostsChanged.mockImplementation(async listener => {
    changed = listener;
    return () => {};
  });
  root = createRoot(document.createElement('div'));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

test('only the newest SSH refresh can update the workspace and host count', async () => {
  await act(async () => root.render(<Harness />));
  const older = Promise.withResolvers<Workspace>();
  const newer = Promise.withResolvers<Workspace>();
  const olderHosts = Promise.withResolvers<SshHostsSnapshot>();
  const newerHosts = Promise.withResolvers<SshHostsSnapshot>();
  ports.invokeFinite.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
  ports.listSshHosts.mockReturnValueOnce(olderHosts.promise).mockReturnValueOnce(newerHosts.promise);

  await act(async () => { changed(); changed(); });
  expect(ports.invokeFinite.mock.calls).toEqual([['load_workspace'], ['load_workspace']]);
  const current = { ...empty, repositories: [repository('current')] };
  await act(async () => {
    newer.resolve(current);
    newerHosts.resolve({ revision: 3, hosts: [{
      id: 'ssh_0123456789abcdef', label: 'Remote', hostname: 'remote.example.test',
      username: 'owner', port: 22, authMethod: 'agent', state: 'connected',
    }] });
  });
  expect(latest).toEqual(current);
  expect(hasConfiguredHosts).toBe(true);

  await act(async () => {
    older.resolve({ ...empty, repositories: [repository('obsolete')] });
    olderHosts.resolve({ revision: 2, hosts: [] });
  });
  expect(latest).toEqual(current);
  expect(hasConfiguredHosts).toBe(true);
});

test('a workspace reload preserves optimistic changes made while its snapshot is in flight', async () => {
  const existing = repository('existing');
  const removedOnHost = repository('removed-on-host');
  const removedInConsole = repository('removed-in-console');
  const initial = { ...empty, repositories: [existing, removedOnHost, removedInConsole] };
  await act(async () => root.render(<Harness initial={initial} />));

  const response = Promise.withResolvers<Workspace>();
  ports.invokeFinite.mockReturnValueOnce(response.promise);
  await act(async () => changed());
  const imported = repository('imported');
  const importedThread = worktree('imported-thread', imported.id);
  await act(async () => setWorkspace(current => ({
    ...current,
    repositories: [imported, existing, removedOnHost],
    threads: [...current.threads, importedThread],
  })));

  const refreshed = repository(existing.id, 'Updated on host');
  await act(async () => response.resolve({
    ...empty, repositories: [refreshed, removedInConsole],
  }));

  expect(latest.repositories).toEqual([imported, refreshed]);
  expect(latest.threads).toEqual([importedThread]);
});

test('switching accounts fences a pending workspace reload', async () => {
  await act(async () => root.render(<Harness userId="first" />));
  const oldResponse = Promise.withResolvers<Workspace>();
  ports.invokeFinite.mockReturnValueOnce(oldResponse.promise);
  await act(async () => changed());

  await act(async () => root.render(<Harness userId="second" />));
  const current = { ...empty, repositories: [repository('second-account')] };
  await act(async () => setWorkspace(current));
  await act(async () => oldResponse.resolve({ ...empty, repositories: [repository('first-account')] }));
  expect(latest).toEqual(current);
});
