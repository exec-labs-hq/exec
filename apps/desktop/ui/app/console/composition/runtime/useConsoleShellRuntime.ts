import { useCallback, useEffect } from 'react';

import { loadWorkspace } from '../../../../platform/tauri/projects/workspace.js';
import { onArchiveRestored } from '../../../../platform/tauri/projects/archive-events.js';
import { useRepositoryFlow, useRepositoryOperation } from '../../../../features/projects/public.js';
import { execClerkAppearance } from '../../../../platform/clerk/clerk-appearance.js';
import { useConfirmLeave } from '../../navigation/public.js';
import { useConsoleNavigation } from '../../navigation/useConsoleNavigation.js';
import { useQuitConfirmation } from '../../shell/useQuitConfirmation.js';

import type { useConsoleRootState } from './useConsoleRootState.js';
import type { useConsoleWorkspaceRuntime } from './useConsoleWorkspaceRuntime.js';

interface ConsoleShellRuntimeInput {
  root: ReturnType<typeof useConsoleRootState>;
  workspace: ReturnType<typeof useConsoleWorkspaceRuntime>;
}

/** Assembles navigation, repository flow, and quit controls without owning feature state. */
export function useConsoleShellRuntime({ root, workspace }: ConsoleShellRuntimeInput) {
  const confirmLeave = useConfirmLeave();
  const openProfile = useCallback(() => root.openUserProfile(execClerkAppearance()), [root.openUserProfile]);
  const navigation = useConsoleNavigation({
    activeThreadId: workspace.activeThreadId,
    activeThreadIdRef: workspace.activeThreadIdRef,
    confirmLeave,
    openProfile,
    openThreadWorkspace: workspace.openThreadWorkspace,
    setActiveTaskConversationId: root.taskRuntimeState.setActiveTaskConversationId,
    setActiveThreadId: workspace.setActiveThreadId,
    setHomeComposerFocusRequest: root.homeDraft.setHomeComposerFocusRequest,
    setHomeRepositoryId: root.homeDraft.setHomeRepositoryId,
    setHomeWorkMode: root.homeDraft.setHomeWorkMode,
    setRouteDirect: root.setRouteDirect,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
    workspaceTabsByThreadRef: workspace.workspaceTabsByThreadRef,
    workspaceTabsRef: workspace.workspaceTabsRef,
  });
  const quit = useQuitConfirmation();
  const operation = useRepositoryOperation();
  const repositoryFlow = useRepositoryFlow({
    confirmLeave,
    goHomeForNewWork: navigation.goHomeForNewWork,
    openThreadWorkspace: workspace.openThreadWorkspace,
    operations: { runOperation: operation.runOperation },
    workspace: { value: root.workspace, setValue: root.setWorkspace },
  });

  useEffect(() => {
    let active = true;
    let generation = 0;
    const refresh = () => {
      const request = ++generation;
      void loadWorkspace().then((stored) => {
        if (active && request === generation) root.setWorkspace(stored);
      }).catch(() => {
        if (active && request === generation)
          repositoryFlow.setRepositoryFlowError('Projects could not be loaded. Try again.');
      });
    };
    const stop = onArchiveRestored((kind) => {
      if (kind === 'project') refresh();
    });
    refresh();
    return () => {
      active = false;
      stop();
    };
  }, []);

  return { confirmLeave, ...navigation, ...operation, ...quit, ...repositoryFlow };
}
