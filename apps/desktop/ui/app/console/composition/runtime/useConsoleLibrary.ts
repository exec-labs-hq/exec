import { useLibraryOpen } from '../../../../features/library/public.js';
import type { useConsoleRootState } from './useConsoleRootState.js';
import type { useConsoleWorkspaceRuntime } from './useConsoleWorkspaceRuntime.js';
import type { useConsoleShellRuntime } from './useConsoleShellRuntime.js';
import type { useConsoleWorkspaceCommands } from './useConsoleWorkspaceCommands.js';
import type { useConsoleConversationCore } from './useConsoleConversationCore.js';

interface Options {
  root: ReturnType<typeof useConsoleRootState>;
  workspace: ReturnType<typeof useConsoleWorkspaceRuntime>;
  shell: ReturnType<typeof useConsoleShellRuntime>;
  commands: ReturnType<typeof useConsoleWorkspaceCommands>;
  conversation: ReturnType<typeof useConsoleConversationCore>;
}

/** Adapts Console ownership ports to Library; inventory and presentation stay in the feature. */
export function useConsoleLibrary({ root, workspace, shell, commands, conversation }: Options) {
  return useLibraryOpen({
    recordThreadUse: shell.recordThreadUse,
    userId: root.currentUser?.id ?? null,
    route: root.route,
    activeThreadIdRef: workspace.activeThreadIdRef,
    workspaceTabsRef: workspace.workspaceTabsRef,
    workspaceTabsByThreadRef: workspace.workspaceTabsByThreadRef,
    workspaceSplit: workspace.workspaceSplit,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
    setWorkspaceSplit: workspace.setWorkspaceSplit,
    setWorkspaceRailVisibility: workspace.setWorkspaceRailVisibility,
    confirmLeave: shell.confirmLeave,
    navigateAfterLeaveConfirmed: shell.navigateAfterLeaveConfirmed,
    pinCanvas: conversation.pinCanvas,
    returnCanvasTab: commands.returnCanvasTab,
  });
}
