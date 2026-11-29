import type { Workspace } from '../../../entities/workspace/model/workspace.js';
import { getMockWorkspace } from '../files/preview.js';
import { invokeFinite } from '../client.js';
import { isBrowserPreview } from '../runtime.js';
import { invokeOnHost, isRemoteHostId, toVirtualRemotePath } from '../hosts.js';

export interface RepositoryDefaults {
  repositoriesRoot: string;
}

/** The native host resolves this path so the WebView never guesses a platform home directory. */
export const getRepositoryDefaults = (hostId?: string): Promise<RepositoryDefaults> => {
  if (isBrowserPreview) {
    return Promise.resolve({
      repositoriesRoot: isRemoteHostId(hostId) && hostId
        ? toVirtualRemotePath(hostId, '/home/user/exec/repositories')
        : '/mock/exec/repositories',
    });
  }
  return isRemoteHostId(hostId) && hostId
    ? invokeOnHost<RepositoryDefaults>(hostId, 'get_repository_defaults', {})
    : invokeFinite<RepositoryDefaults>('get_repository_defaults');
};

/** Hydrate persisted repositories and active worktrees from native storage. */
export const loadWorkspace = (): Promise<Workspace> =>
  isBrowserPreview
    ? getMockWorkspace().then((workspace) => ({
      ...workspace,
      threads: workspace.threads.filter((thread) => thread.state === 'active'),
    }))
    : invokeFinite<Workspace>('load_workspace');

/** Read durable archives separately from the active workspace. */
export const loadArchivedWorkspace = async (): Promise<Workspace> => {
  const workspace = isBrowserPreview
    ? await getMockWorkspace()
    : await invokeFinite<Workspace>('load_workspace', { include_archived: true });
  return {
    ...workspace,
    threads: workspace.threads
      .filter((thread) => thread.state === 'archived')
      .sort((left, right) => (right.archivedAt ?? 0) - (left.archivedAt ?? 0)),
  };
};

/** Remove a repository and its native workspace metadata. */
export const deleteRepository = (repositoryId: string): Promise<void> =>
  isBrowserPreview ? Promise.resolve() : invokeFinite('delete_repository', { repository_id: repositoryId });
