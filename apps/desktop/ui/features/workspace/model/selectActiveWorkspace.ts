import type { Repository, Thread, Workspace } from '../../../entities/workspace/model/workspace.js';

export interface ActiveWorkspaceEntities {
  activeRepository: Repository | null;
  activeThread: Thread | null;
}

/** Resolve the current repository only through the active worktree. */
export function selectActiveWorkspace(
  workspace: Pick<Workspace, 'repositories' | 'threads'>,
  activeThreadId: string | null,
): ActiveWorkspaceEntities {
  const activeThread = workspace.threads.find((thread) => thread.id === activeThreadId) ?? null;
  const activeRepository = workspace.repositories.find(
    (repository) => repository.id === activeThread?.repositoryId,
  ) ?? null;
  return { activeRepository, activeThread };
}
