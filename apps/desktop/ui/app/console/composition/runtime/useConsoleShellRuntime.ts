import { useCallback, useEffect } from 'react';

import { useLoopWorkspaceRefresh } from '../../../../features/loops/public.js';
import { onArchiveRestored } from '../../../../platform/tauri/projects/archive-events.js';
import { useRepositoryFlow, useRepositoryOperation, useRepositoryUserNavigation } from '../../../../features/projects/public.js';
import { parseConsoleRoute } from '../../model/route.js';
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
    userId: root.currentUser?.id ?? null,
    confirmLeave,
    goHomeForNewWork: navigation.goHomeForNewWork,
    openThreadWorkspace: workspace.openThreadWorkspace,
    operations: { runOperation: operation.runOperation },
    workspace: { value: root.workspace, setValue: root.setWorkspace },
  });
  const explicit = useRepositoryUserNavigation(root.workspace.threads, repositoryFlow.setRepositoryFlowError,
    JSON.stringify([root.currentUser?.id ?? null, root.route, workspace.activeThreadId]));
  const navigate = (target: string) => {
    explicit.cancelExplicitThreadActions();
    navigation.navigate(target);
  };
  const navigateExplicitly = (target: string) => {
    const parsed = parseConsoleRoute(target);
    if (parsed.kind !== 'thread') { navigate(target); return; }
    void explicit.runExplicitThreadAction(parsed.threadId, () => navigation.navigateAfterLeaveConfirmed(target), confirmLeave);
  };

  const refreshWorkspace = useLoopWorkspaceRefresh({
    userId: root.currentUser?.id ?? null,
    onSnapshot: root.setWorkspace,
    onError: () => repositoryFlow.setRepositoryFlowError('Projects could not be loaded. Try again.'),
  });
  useEffect(() => onArchiveRestored((kind) => {
    if (kind === 'project') refreshWorkspace();
  }), [refreshWorkspace]);

  return { confirmLeave, ...navigation, ...operation, ...quit, ...repositoryFlow, ...explicit, navigate, navigateExplicitly,
    goBack: () => { explicit.cancelExplicitThreadActions(); navigation.goBack(); },
    goForward: () => { explicit.cancelExplicitThreadActions(); navigation.goForward(); },
  };
}
