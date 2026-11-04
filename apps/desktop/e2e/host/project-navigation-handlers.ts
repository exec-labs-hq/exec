import type { RepositoryUserNavigation } from '../../ui/platform/tauri/projects/navigation.js';
import type { PlaywrightTauriHost } from './tauri-host.js';

export function registerProjectNavigationHandlers(host: PlaywrightTauriHost): void {
  const records = new Map<string, RepositoryUserNavigation>();
  const eligible = (repositoryId: string, threadId: string) => host.state.fapi.signedIn
    && host.state.workspace.repositories.some((repository) => repository.id === repositoryId)
    ? host.state.workspace.threads.find((thread) => thread.id === threadId && thread.repositoryId === repositoryId && thread.state === 'active') ?? null
    : null;
  const key = (repositoryId: string) => `${host.state.fapi.userId}\0${repositoryId}`;
  host.registerHandler('repository_record_user_navigation', (args) => {
    const repositoryId = String(args.repository_id ?? '');
    const threadId = String(args.thread_id ?? '');
    if (!eligible(repositoryId, threadId)) throw { code: 'not_found', message: 'Choose an available project workspace.', retryable: false };
    const record = { userId: host.state.fapi.userId, repositoryId, lastUserThreadId: threadId,
      selectedAtMs: host.state.nowMs, revision: (records.get(key(repositoryId))?.revision ?? 0) + 1 };
    records.set(key(repositoryId), record);
    return record;
  });
  host.registerHandler('repository_resolve_user_navigation', (args) => {
    const repositoryId = String(args.repository_id ?? '');
    const record = records.get(key(repositoryId));
    return record ? eligible(repositoryId, record.lastUserThreadId) : null;
  });
}
