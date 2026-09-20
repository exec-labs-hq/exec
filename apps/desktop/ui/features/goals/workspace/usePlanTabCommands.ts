import { useCallback, useRef, type Dispatch, type SetStateAction } from 'react';

import type { Repository, Thread } from '../../../entities/workspace/model/workspace.js';
import type { RemotePlan } from '../model/contracts.js';
import { errorMessage } from '../../../platform/tauri/operations.js';

interface UsePlanTabCommandsOptions {
  activeRepository: Repository | null;
  activeThreadIdRef: { current: string | null };
  confirmLeave: () => Promise<boolean>;
  currentUserId: string | undefined;
  latestRepositoryThread: (threads: Thread[], repositoryId: string, activeThreadId: string | null) => Thread | null;
  openPlanInWorkspace: (planId: string) => Promise<boolean>;
  planMatchesRepository: (plan: RemotePlan, repository: Repository) => boolean;
  plans: readonly RemotePlan[];
  repositoryFlowBusy: boolean;
  setRepositoryFlowError: Dispatch<SetStateAction<string | null>>;
  startPlanFlow: (repositoryId: string, prompt: string, targetThread?: Thread | null) => Promise<void>;
  untitledPlanTitle: string;
  workspaceThreads: Thread[];
}

/** Opens a reusable unnamed Plan draft or starts one new Plan flow at a time. */
export function usePlanTabCommands({
  activeRepository,
  activeThreadIdRef,
  confirmLeave,
  currentUserId,
  latestRepositoryThread,
  openPlanInWorkspace,
  planMatchesRepository,
  plans,
  repositoryFlowBusy,
  setRepositoryFlowError,
  startPlanFlow,
  untitledPlanTitle,
  workspaceThreads,
}: UsePlanTabCommandsOptions): {
  createPlanTab: () => void;
} {
  const planTabOpeningRef = useRef(false);

  const createPlanTab = useCallback((): void => {
    if (!activeRepository || repositoryFlowBusy || planTabOpeningRef.current) return;
    // Latch before either asynchronous branch so a second click cannot create
    // another Plan while the leave confirmation or reusable-draft open awaits.
    planTabOpeningRef.current = true;
    const repository = activeRepository;
    const repositoryId = repository.id;
    const reusableDraft = plans
      .filter(
        (plan) =>
          !plan.confirmedPlanRevisionId &&
          plan.title === untitledPlanTitle &&
          plan.ownerUserId === currentUserId &&
          planMatchesRepository(plan, repository),
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
    if (reusableDraft) {
      void openPlanInWorkspace(reusableDraft.id)
        .catch((error: unknown) => setRepositoryFlowError(errorMessage(error)))
        .finally(() => {
          planTabOpeningRef.current = false;
        });
      return;
    }
    void confirmLeave()
      .then((mayLeave) => {
        if (!mayLeave) return undefined;
        return startPlanFlow(
          repositoryId,
          untitledPlanTitle,
          latestRepositoryThread(workspaceThreads, repositoryId, activeThreadIdRef.current),
        );
      })
      .finally(() => {
        planTabOpeningRef.current = false;
      });
  }, [
    activeRepository,
    activeThreadIdRef,
    confirmLeave,
    currentUserId,
    latestRepositoryThread,
    openPlanInWorkspace,
    planMatchesRepository,
    plans,
    repositoryFlowBusy,
    setRepositoryFlowError,
    startPlanFlow,
    untitledPlanTitle,
    workspaceThreads,
  ]);

  return { createPlanTab };
}
