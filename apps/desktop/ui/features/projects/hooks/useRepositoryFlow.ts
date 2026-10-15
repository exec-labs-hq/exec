import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react';

import type { Repository, Thread, Workspace } from '../../../entities/workspace/model/workspace.js';
import { pickFolder } from '../../../platform/tauri/projects/picker.js';
import {
  startClone,
  startCreateThreadWorktree,
  startRegisterRepository,
  startScaffold,
} from '../../../platform/tauri/projects/starts.js';
import { getRepositoryDefaults } from '../../../platform/tauri/projects/workspace.js';
import { errorMessage, type OperationSnapshot } from '../../../platform/tauri/operations.js';
import { useCoreEvent } from '../../../components/hooks/index.js';
import { useRepositoryFlowFeedback } from './useRepositoryFlowFeedback.js';

type Setter<Value> = Dispatch<SetStateAction<Value>>;

export type RepositoryAction = 'open' | 'github' | 'quick-start';

export interface UseRepositoryFlowOptions {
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
  openRepositoryWithThread: (repository: Repository) => Promise<void>;
  retryRepositoryDefaults: () => Promise<void>;
  startClone: typeof startClone;
  startNewWorkForImportedRepository: (repository: Repository) => Promise<void>;
  startScaffold: typeof startScaffold;
}

/** Owns repository import/open intent, but never creates work from an import. */
export function useRepositoryFlow(options: UseRepositoryFlowOptions): RepositoryFlow {
  const [repositoryAction, setRepositoryAction] = useState<RepositoryAction | null>(null);
  const [repositoryDefaultsRoot, setRepositoryDefaultsRoot] = useState('');
  const feedback = useRepositoryFlowFeedback();
  const { repositoryFlowError, setRepositoryFlowError } = feedback;
  const [repositoryFlowBusy, setRepositoryFlowBusy] = useState(false);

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
    const existing = options.workspace.value.threads
      .filter((thread) => thread.repositoryId === repository.id)
      .sort((left, right) => right.lastActive - left.lastActive)[0];
    const thread: Thread = existing ?? await options.operations.runOperation(
      await startCreateThreadWorktree(repository.id, ''),
    );
    options.workspace.setValue((current) => ({
      ...current,
      repositories: [repository, ...current.repositories.filter((item) => item.id !== repository.id)],
      threads: [thread, ...current.threads.filter((item) => item.id !== thread.id)],
    }));
    options.openThreadWorkspace(thread.id, !existing);
  }, [options]);

  const openLocalRepository = useCallback(async (): Promise<void> => {
    setRepositoryFlowError(null);
    const path = await pickFolder('Open Project');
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
  }, [options.operations, startNewWorkForImportedRepository]);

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
    openRepositoryWithThread,
    retryRepositoryDefaults,
    startClone,
    startNewWorkForImportedRepository,
    startScaffold,
  };
}
