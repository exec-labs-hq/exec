import type { ScaffoldRequirements, ScaffoldTemplate } from '../../../entities/workspace/model/scaffold.js';
import type { Repository, Thread } from '../../../entities/workspace/model/workspace.js';
import type { OperationSnapshot } from '../operations.js';
import { invokeFinite } from '../client.js';
import { getMockWorkspace } from '../files/preview.js';
import { isBrowserPreview } from '../runtime.js';
import { invokeOnHost, isRemoteHostId, toVirtualRemotePath } from '../hosts.js';

const registerMockRepository = async (path: string): Promise<Repository> => {
  const workspace = await getMockWorkspace();
  const existing = workspace.repositories.find((repository) => repository.path === path);
  if (existing) return existing;
  const now = Date.now();
  const repository: Repository = {
    id: crypto.randomUUID(),
    name: path.split('/').filter(Boolean).at(-1) ?? 'Repository',
    path,
    baseBranch: 'main',
    origin: 'local',
    color: 'var(--color-act)',
    createdAt: now,
    updatedAt: now,
  };
  workspace.repositories.unshift(repository);
  return repository;
};

export const startClone = (
  url: string,
  location: string,
  hostId?: string,
): Promise<OperationSnapshot<Repository>> => {
  const resolvedLocation = isRemoteHostId(hostId) && hostId ? toVirtualRemotePath(hostId, location) : location;
  const repoName = url.replace(/\/$/, '').split(/[/:]/).at(-1)?.replace(/\.git$/, '') ?? 'repo';
  return isBrowserPreview
    ? registerMockRepository(`${resolvedLocation}/${repoName}`).then((repository) => ({
      id: crypto.randomUUID(),
      kind: 'clone_repository',
      state: 'succeeded',
      phase: 'complete',
      message: 'Repository cloned.',
      startedAtMs: Date.now(),
      lastProgressAtMs: Date.now(),
      result: repository,
    }))
    : invokeFinite<OperationSnapshot<Repository>>('start_clone', { url, location: resolvedLocation });
};

export const checkScaffoldRequirements = (
  template: ScaffoldTemplate,
  hostId?: string,
): Promise<ScaffoldRequirements> => {
  if (isBrowserPreview) {
    return Promise.resolve({ nodeAvailable: true, pythonAvailable: true, installer: 'homebrew' });
  }
  return isRemoteHostId(hostId) && hostId
    ? invokeOnHost<ScaffoldRequirements>(hostId, 'check_scaffold_requirements', { template })
    : invokeFinite<ScaffoldRequirements>('check_scaffold_requirements', { template });
};
export const startInstallScaffoldRequirement = (
  requirement: 'node' | 'python',
  installer: 'homebrew' | 'winget',
): Promise<OperationSnapshot> =>
  isBrowserPreview
    ? Promise.resolve({
      id: crypto.randomUUID(),
      kind: 'install_runtime',
      state: 'succeeded',
      phase: 'complete',
      message: 'Installation complete.',
      startedAtMs: Date.now(),
      lastProgressAtMs: Date.now(),
    })
    : invokeFinite<OperationSnapshot>('start_install_scaffold_requirement', { requirement, installer });

export const startScaffold = (
  name: string,
  parent: string,
  template: ScaffoldTemplate,
  hostId?: string,
): Promise<OperationSnapshot<Repository>> => {
  const resolvedParent = isRemoteHostId(hostId) && hostId ? toVirtualRemotePath(hostId, parent) : parent;
  return isBrowserPreview
    ? registerMockRepository(`${resolvedParent}/${name}`).then((repository) => ({
      id: crypto.randomUUID(),
      kind: 'scaffold_repository',
      state: 'succeeded',
      phase: 'complete',
      message: 'Repository created.',
      startedAtMs: Date.now(),
      lastProgressAtMs: Date.now(),
      result: repository,
    }))
    : invokeFinite<OperationSnapshot<Repository>>('start_scaffold', { name, parent: resolvedParent, template });
};

export const startRegisterRepository = (
  path: string,
  hostId?: string,
): Promise<OperationSnapshot<Repository>> => {
  const resolvedPath = isRemoteHostId(hostId) && hostId ? toVirtualRemotePath(hostId, path) : path;
  return isBrowserPreview
    ? registerMockRepository(resolvedPath).then((repository) => ({
      id: crypto.randomUUID(),
      kind: 'register_repository',
      state: 'succeeded',
      phase: 'complete',
      message: 'Repository opened.',
      startedAtMs: Date.now(),
      lastProgressAtMs: Date.now(),
      result: repository,
    }))
    : invokeFinite<OperationSnapshot<Repository>>('start_register_repository', { path: resolvedPath });
};

const createMockThreadWorktree = async (repositoryId: string, title: string): Promise<Thread> => {
  const workspace = await getMockWorkspace();
  const repository = workspace.repositories.find((item) => item.id === repositoryId);
  if (!repository) throw new Error('unknown repository');
  const existingIds = new Set(workspace.threads.map((thread) => thread.id));
  const alphabet = '0123456789abcdefghijklmnopqrstuvwxyz';
  let id: string;
  do {
    const slug = Array.from({ length: 5 }, () => alphabet[Math.floor(Math.random() * 36)]).join('');
    id = `wt-${slug}`;
  } while (existingIds.has(id));
  const now = Date.now();
  const thread: Thread = {
    id,
    repositoryId,
    title: title.trim() || 'Untitled',
    branch: id,
    worktreePath: `/mock/.exec-threads/${repositoryId}/${id}`,
    state: 'active',
    archiveCommit: null,
    archivedAt: null,
    lastActive: now,
    pinned: false,
    createdAt: now,
    updatedAt: now,
  };
  workspace.threads.unshift(thread);
  return thread;
};

export const startCreateThreadWorktree = (
  repositoryId: string,
  title: string,
  requestId?: string,
): Promise<OperationSnapshot<Thread>> =>
  isBrowserPreview
    ? createMockThreadWorktree(repositoryId, title).then((thread) => ({
      id: crypto.randomUUID(),
      kind: 'create_worktree',
      state: 'succeeded',
      phase: 'complete',
      message: 'Thread workspace created.',
      startedAtMs: Date.now(),
      lastProgressAtMs: Date.now(),
      result: thread,
    }))
    : invokeFinite<OperationSnapshot<Thread>>('start_create_worktree', { repository_id: repositoryId, title, ...(requestId ? { request_id: requestId } : {}) });

const archiveMockThreadWorktree = async (threadId: string): Promise<void> => {
  const workspace = await getMockWorkspace();
  const now = Date.now();
  workspace.threads = workspace.threads.map((thread) =>
    thread.id === threadId
      ? { ...thread, state: 'archived', archiveCommit: 'mock-archive', archivedAt: Math.floor(now / 1000), updatedAt: now }
      : thread,
  );
};

/** Archive the worktree after its active sessions and tabs have been resolved. */
export const startArchiveThreadWorktree = (threadId: string): Promise<OperationSnapshot<{ threadId: string }>> =>
  isBrowserPreview
    ? archiveMockThreadWorktree(threadId).then(() => ({
        id: crypto.randomUUID(), kind: 'archive_worktree', state: 'succeeded', phase: 'complete',
        message: 'Thread workspace archived.', startedAtMs: Date.now(), lastProgressAtMs: Date.now(), result: { threadId },
      }))
    : invokeFinite<OperationSnapshot<{ threadId: string }>>('start_archive_worktree', { thread_id: threadId });
