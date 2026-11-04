import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { Thread, Workspace } from '../../../entities/workspace/model/workspace.js';
import { recordRepositoryUserNavigation, resolveRepositoryUserNavigation } from '../../../platform/tauri/projects/navigation.js';
import { startCreateThreadWorktree } from '../../../platform/tauri/projects/starts.js';
import { errorMessage } from '../../../platform/tauri/operations.js';
import type { RepositoryOperationController } from './useRepositoryOperation.js';
import type { RepositoryWorktreeChoice } from '../model/repository-worktree-choice.js';

type PendingChoice = {
  repositoryId: string; title: string; requestId: string;
  scope: { userId: string | null };
  resolve: (thread: Thread | null) => void;
};

interface Options {
  userId: string | null;
  workspace: { value: Workspace; setValue: Dispatch<SetStateAction<Workspace>> };
  operations: Pick<RepositoryOperationController, 'runOperation'>;
}

/** A missing native pointer requires a person's explicit worktree choice. */
export function useRepositoryWorktreeChoice({ userId, workspace, operations }: Options) {
  const [pending, setPending] = useState<PendingChoice | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingRef = useRef<PendingChoice | null>(null);
  const latestWorkspace = useRef(workspace.value);
  latestWorkspace.current = workspace.value;
  const busyRef = useRef(false);
  const mounted = useRef(true);
  const scope = useRef({ userId });
  if (scope.current.userId !== userId) scope.current = { userId };
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    const account = scope.current;
    return () => {
      if (pendingRef.current?.scope === account) {
        pendingRef.current.resolve(null); pendingRef.current = null;
      }
      busyRef.current = false;
      if (mounted.current) { setPending(null); setBusy(false); setError(null); }
    };
  }, [userId]);
  useEffect(() => {
    const choice = pendingRef.current;
    if (choice && !workspace.value.repositories.some(item => item.id === choice.repositoryId)) {
      pendingRef.current = null; choice.resolve(null); setPending(null); setBusy(false); busyRef.current = false;
    }
  }, [pending, workspace.value.repositories]);
  const current = (choice: PendingChoice) => mounted.current && scope.current === choice.scope && pendingRef.current === choice
    && latestWorkspace.current.repositories.some(item => item.id === choice.repositoryId);
  const finish = (choice: PendingChoice, thread: Thread | null) => {
    if (!current(choice)) return;
    pendingRef.current = null;
    setPending(null);
    choice?.resolve(thread);
  };
  const resolveRepositoryWorktree = useCallback(async (repositoryId: string, title = '', signal?: AbortSignal): Promise<Thread | null> => {
    if (signal?.aborted) return null;
    const account = scope.current;
    const thread = await resolveRepositoryUserNavigation(repositoryId);
    if (signal?.aborted || !mounted.current || scope.current !== account) return null;
    if (!latestWorkspace.current.repositories.some(item => item.id === repositoryId)) return null;
    if (thread) return { ...latestWorkspace.current.threads.find(item => item.id === thread.id), ...thread };
    if (pendingRef.current) throw new Error('Finish choosing a workspace before starting another request.');
    return new Promise(resolve => {
      const cancel = () => {
        if (pendingRef.current !== choice) return;
        pendingRef.current = null; choice.resolve(null); busyRef.current = false;
        if (mounted.current) { setPending(null); setBusy(false); setError(null); }
      };
      const choice: PendingChoice = { repositoryId, title, scope: account, requestId: crypto.randomUUID(),
        resolve: thread => { signal?.removeEventListener('abort', cancel); resolve(thread); } };
      signal?.addEventListener('abort', cancel, { once: true });
      pendingRef.current = choice; setPending(choice); setError(null);
    });
  }, [userId, workspace.value]);
  const choose = async (threadId?: string) => {
    const choice = pendingRef.current;
    if (!choice || !current(choice) || busyRef.current) return;
    busyRef.current = true; setBusy(true); setError(null);
    try {
      let thread: Thread | undefined;
      if (threadId) thread = workspace.value.threads.find(item => item.id === threadId && item.repositoryId === choice.repositoryId && item.state === 'active');
      else {
        const accepted = await startCreateThreadWorktree(choice.repositoryId, choice.title, choice.requestId);
        if (!current(choice)) return;
        thread = await operations.runOperation<Thread>(accepted);
      }
      if (!current(choice)) return;
      if (!thread) throw new Error('Choose an available project workspace.');
      await recordRepositoryUserNavigation(choice.repositoryId, thread.id);
      if (!current(choice)) return;
      workspace.setValue(current => ({ ...current, threads: current.threads.some(item => item.id === thread.id) ? current.threads : [thread, ...current.threads] }));
      finish(choice, thread);
    } catch (reason) { if (current(choice)) setError(errorMessage(reason)); }
    finally { if (scope.current === choice.scope && mounted.current && (!pendingRef.current || pendingRef.current === choice)) { busyRef.current = false; setBusy(false); } }
  };
  const repository = workspace.value.repositories.find(item => item.id === pending?.repositoryId);
  const worktreeChoice: RepositoryWorktreeChoice | null = pending && current(pending) && repository ? {
    repository,
    threads: workspace.value.threads.filter(thread => thread.repositoryId === repository.id && thread.state === 'active'),
    busy, error,
    onSelect: threadId => { void choose(threadId); },
    onCreate: () => { void choose(); },
    onCancel: () => { if (!busyRef.current) finish(pending, null); },
  } : null;
  return { resolveRepositoryWorktree, worktreeChoice };
}
