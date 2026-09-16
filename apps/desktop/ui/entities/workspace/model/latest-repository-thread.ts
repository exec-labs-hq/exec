import type { Thread } from './workspace.js';

/** Chooses the active repository thread, otherwise its most recently used thread. */
export function latestRepositoryThread(
  threads: Thread[],
  repositoryId: string,
  activeThreadId: string | null,
): Thread | null {
  const active = threads.find((candidate) => candidate.id === activeThreadId) ?? null;
  if (active?.repositoryId === repositoryId) return active;
  return threads.filter((candidate) => candidate.repositoryId === repositoryId)
    .sort((left, right) => right.lastActive - left.lastActive)[0] ?? null;
}
