import type { Thread } from '../../../entities/workspace/model/workspace.js';
import { invokeFinite } from '../client.js';
import { getMockWorkspace } from '../files/preview.js';
import { isBrowserPreview } from '../runtime.js';

export interface RepositoryUserNavigation {
  userId: string;
  repositoryId: string;
  lastUserThreadId: string;
  selectedAtMs: number;
  revision: number;
}

const previewSelection = new Map<string, RepositoryUserNavigation>();
let pendingRecords = 0;
let recordQueue: Promise<void> = Promise.resolve();

export const resolveRepositoryUserNavigation = async (repositoryId: string): Promise<Thread | null> => {
  if (!isBrowserPreview) return invokeFinite('repository_resolve_user_navigation', { repository_id: repositoryId });
  const workspace = await getMockWorkspace();
  if (!workspace.repositories.some(repository => repository.id === repositoryId)) return null;
  const selected = previewSelection.get(repositoryId)?.lastUserThreadId;
  return workspace.threads.find(thread => thread.id === selected && thread.repositoryId === repositoryId && thread.state === 'active') ?? null;
};

const recordNavigation = async (repositoryId: string, threadId: string): Promise<RepositoryUserNavigation> => {
  if (!isBrowserPreview) return invokeFinite('repository_record_user_navigation', { repository_id: repositoryId, thread_id: threadId });
  const workspace = await getMockWorkspace();
  if (!workspace.repositories.some(repository => repository.id === repositoryId)
    || !workspace.threads.some(thread => thread.id === threadId && thread.repositoryId === repositoryId && thread.state === 'active')) {
    throw new Error('Choose an available project workspace.');
  }
  const value = { userId: 'preview', repositoryId, lastUserThreadId: threadId, selectedAtMs: Date.now(), revision: (previewSelection.get(repositoryId)?.revision ?? 0) + 1 };
  previewSelection.set(repositoryId, value);
  return value;
};

/** Native checkout verification can finish out of order, so serialize explicit writes. */
export const recordRepositoryUserNavigation = (repositoryId: string, threadId: string): Promise<RepositoryUserNavigation> => {
  if (pendingRecords >= 32) return Promise.reject(new Error('Finish opening a workspace before choosing another.'));
  pendingRecords += 1;
  const next = recordQueue.then(() => recordNavigation(repositoryId, threadId));
  recordQueue = next.then(() => undefined, () => undefined);
  return next.finally(() => { pendingRecords -= 1; });
};
