import type { Workspace } from '../../../entities/workspace/model/workspace.js';
import type { LibraryLocation } from './types.js';

/** Native supplies absolute checkout paths; trailing separators do not create another checkout. */
export const libraryPathKey = (path: string): string => path.replace(/\/+$/, '') || '/';

export function buildLibraryLocations(workspace: Workspace, activeThreadId?: string | null): LibraryLocation[] {
  const locations = new Map<string, LibraryLocation>();
  const repositories = new Map(workspace.repositories.map(repository => [repository.id, repository]));
  const threads = workspace.threads
    .filter(thread => thread.worktreePath && thread.state === 'active')
    .sort((left, right) => Number(right.id === activeThreadId) - Number(left.id === activeThreadId)
      || right.lastActive - left.lastActive);
  for (const thread of threads) {
    const repository = repositories.get(thread.repositoryId);
    if (!repository) continue;
    const path = libraryPathKey(thread.worktreePath);
    const key = `${repository.id}:${path}`;
    const existing = locations.get(key);
    if (existing) {
      const priorIds = existing.threadIds ?? (existing.threadId ? [existing.threadId] : []);
      if (!priorIds.includes(thread.id)) {
        locations.set(key, { ...existing, threadIds: [...priorIds, thread.id] });
      }
      continue;
    }
    locations.set(key, {
      key,
      repositoryId: repository.id,
      repositoryName: repository.name,
      threadId: thread.id,
      threadIds: [thread.id],
      name: thread.branch || repository.baseBranch || 'main',
      path,
    });
  }
  for (const repository of repositories.values()) {
    const hasActiveLocation = [...locations.values()].some(loc => loc.repositoryId === repository.id);
    if (hasActiveLocation) continue;
    const path = libraryPathKey(repository.path);
    const key = `${repository.id}:${path}`;
    locations.set(key, {
      key,
      repositoryId: repository.id,
      repositoryName: repository.name,
      threadId: null,
      threadIds: [],
      name: repository.baseBranch || 'main',
      path,
    });
  }
  return [...locations.values()];
}
