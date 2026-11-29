import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react';

import type { Repository, Thread, Workspace } from '../../../entities/workspace/model/workspace.js';
import { pickFolder } from '../../../platform/tauri/projects/picker.js';
import {
  startClone,
  startRegisterRepository,
  startScaffold,
} from '../../../platform/tauri/projects/starts.js';
import { getRepositoryDefaults } from '../../../platform/tauri/projects/workspace.js';
import { errorMessage, type OperationSnapshot } from '../../../platform/tauri/operations.js';
import { recordRepositoryUserNavigation } from '../../../platform/tauri/projects/navigation.js';
import { useCoreEvent } from '../../../components/hooks/index.js';
import { isRemoteHostId } from '../../../entities/ssh-host/public.js';
import { getSharedHomeHostId } from '../../home/public.js';
import { useRepositoryFlowFeedback } from './useRepositoryFlowFeedback.js';
import { useRepositoryWorktreeChoice } from './useRepositoryWorktreeChoice.js';
import { useSshWorkspaceSync } from './useSshWorkspaceSync.js';
import type { RepositoryWorktreeChoice } from '../model/repository-worktree-choice.js';

type Setter<Value> = Dispatch<SetStateAction<Value>>;

export type RepositoryAction = 'open' | 'github' | 'quick-start';

export interface UseRepositoryFlowOptions {
  userId: string | null;
  confirmLeave: () => Promise<boolean>;
  goHomeForNewWork: (repositoryId?: string | null) => void;
  openThreadWorkspace: (threadId: string, fresh?: boolean) => void;
  operations: {
    runOperation: <Result>(accepted: OperationSnapshot<Result>) => Promise<Result>;
  };
  workspace: {
    value: Workspace;
    setValue: Setter<Workspace>;
  };
}

export interface RepositoryFlow {
  resolveRepositoryWorktree: (repositoryId: string, title?: string, signal?: AbortSignal) => Promise<Thread | null>;
  worktreeChoice: RepositoryWorktreeChoice | null;
  repositoryAction: RepositoryAction | null;
  repositoryDefaultsRoot: string;
  repositoryFlowBusy: boolean;
  repositoryFlowError: string | null;
  repositoryFlowRetry: (() => Promise<void>) | null;
  setRepositoryFlowFailure: (message: string, retry: () => Promise<void>) => void;
  setRepositoryAction: Setter<RepositoryAction | null>;
  setRepositoryFlowBusy: Setter<boolean>;
  setRepositoryFlowError: Setter<string | null>;
  browseCloneLocation: () => Promise<string | null>;
  browseScaffoldParent: () => Promise<string | null>;
  handleRepositoryAction: (action: RepositoryAction) => void;
  openLocalRepository: () => Promise<void>;
  openRemoteRepository: () => void;
  startRegisterRepository: typeof startRegisterRepository;
  openRepositoryWithThread: (repository: Repository) => Promise<void>;
  retryRepositoryDefaults: () => Promise<void>;
  startClone: typeof startClone;
  startNewWorkForImportedRepository: (repository: Repository) => Promise<void>;
  startScaffold: typeof startScaffold;
}

/** Owns repository import/open intent, but never creates work from an import. */
export function useRepositoryFlow(options: UseRepositoryFlowOptions): RepositoryFlow {
  const [repositoryAction, setRepositoryAction] = useState<RepositoryAction | null>(null);
  const destination = useRepositoryWorktreeChoice(options);
  const [repositoryDefaultsRoot, setRepositoryDefaultsRoot] = useState('');
  const feedback = useRepositoryFlowFeedback();
  const { repositoryFlowError, setRepositoryFlowError } = feedback;
  const [repositoryFlowBusy, setRepositoryFlowBusy] = useState(false);
  const { hasConfiguredSshHosts } = useSshWorkspaceSync({
    userId: options.userId,
    workspace: options.workspace.value,
    setWorkspace: options.workspace.setValue,
  });

  const retryRepositoryDefaults = useCallback(async (): Promise<void> => {
    try {
      const defaults = await getRepositoryDefaults();
      setRepositoryDefaultsRoot(defaults.repositoriesRoot);
      setRepositoryFlowError((current) =>
        current === 'Project defaults could not be loaded. Try again.' ? null : current,
      );
    } catch {
      setRepositoryFlowError('Project defaults could not be loaded. Try again.');
    }
  }, []);

  useEffect(() => {
    let active = true;
    void getRepositoryDefaults()
      .then((defaults) => {
        if (active) setRepositoryDefaultsRoot(defaults.repositoriesRoot);
      })
      .catch(() => {
        if (active) setRepositoryFlowError('Project defaults could not be loaded. Try again.');
      });
    return () => {
      active = false;
    };
  }, []);

  useCoreEvent('auth:session-changed', () => {
    if (!repositoryDefaultsRoot || repositoryFlowError === 'Project defaults could not be loaded. Try again.') {
      void retryRepositoryDefaults();
    }
  });

  const startNewWorkForImportedRepository = useCallback(async (
    repository: Repository,
  ): Promise<void> => {
    options.workspace.setValue((current) => ({
      ...current,
      repositories: [repository, ...current.repositories.filter((item) => item.id !== repository.id)],
    }));
    if (!(await options.confirmLeave())) return;
    options.goHomeForNewWork(repository.id);
  }, [options]);

  const openRepositoryWithThread = useCallback(async (repository: Repository): Promise<void> => {
    const thread = await destination.resolveRepositoryWorktree(repository.id);
    if (!thread) return;
    await recordRepositoryUserNavigation(repository.id, thread.id);
    options.workspace.setValue((current) => ({
      ...current,
      repositories: [repository, ...current.repositories.filter((item) => item.id !== repository.id)],
      threads: [thread, ...current.threads.filter((item) => item.id !== thread.id)],
    }));
    options.openThreadWorkspace(thread.id, false);
  }, [destination, options]);

  const openLocalRepository = useCallback(async (): Promise<void> => {
    if (hasConfiguredSshHosts || isRemoteHostId(getSharedHomeHostId())) {
      setRepositoryAction('open');
      return;
    }
    setRepositoryFlowError(null);
    let path: string | null;
    try {
      path = await pickFolder('Open Project');
    } catch {
      setRepositoryFlowError("Couldn't open folder picker. Try again.");
      return;
    }
    if (!path) return;
    setRepositoryFlowBusy(true);
    try {
      const repository = await options.operations.runOperation(await startRegisterRepository(path));
      await startNewWorkForImportedRepository(repository);
    } catch (error) {
      if (!(error instanceof Error && error.name === 'cancelled')) {
        setRepositoryFlowError(errorMessage(error));
      }
    } finally {
      setRepositoryFlowBusy(false);
    }
  }, [hasConfiguredSshHosts, options.operations, startNewWorkForImportedRepository]);

  const openRemoteRepository = useCallback((): void => {
    setRepositoryFlowError(null);
    setRepositoryAction('open');
  }, [setRepositoryFlowError]);

  const handleRepositoryAction = useCallback((action: RepositoryAction): void => {
    if (action === 'open') {
      void openLocalRepository();
      return;
    }
    setRepositoryAction(action);
  }, [openLocalRepository]);
  const browseCloneLocation = useCallback(() => pickFolder('Choose clone location'), []);
  const browseScaffoldParent = useCallback(() => pickFolder('Choose parent folder'), []);

  return {
    ...destination,
    repositoryAction,
    repositoryDefaultsRoot,
    repositoryFlowBusy,
    repositoryFlowError,
    repositoryFlowRetry: feedback.repositoryFlowRetry,
    setRepositoryFlowFailure: feedback.setRepositoryFlowFailure,
    setRepositoryAction,
    setRepositoryFlowBusy,
    setRepositoryFlowError,
    browseCloneLocation,
    browseScaffoldParent,
    handleRepositoryAction,
    openLocalRepository,
    openRemoteRepository,
    startRegisterRepository,
    openRepositoryWithThread,
    retryRepositoryDefaults,
    startClone,
    startNewWorkForImportedRepository,
    startScaffold,
  };
}
