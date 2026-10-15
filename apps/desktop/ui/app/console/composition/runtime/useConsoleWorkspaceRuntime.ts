import { useCallback } from 'react';
import { useConsoleReadySignal } from '../../lifecycle/useConsoleReadySignal.js';
import { useFullscreenState } from '../../lifecycle/useFullscreenState.js';
import { useConsoleGridChrome } from '../../shell/useConsoleGridChrome.js';
import {
  selectActiveWorkspace,
  useWorkspaceLayout,
  useWorkspaceTabsRuntime,
} from '../../../../features/workspace/public.js';
import type { useConsoleRootState } from './useConsoleRootState.js';

interface ConsoleWorkspaceRuntimeInput {
  root: ReturnType<typeof useConsoleRootState>;
}

/** Composes final workspace tab and layout ports for the Console shell. */
export function useConsoleWorkspaceRuntime({ root }: ConsoleWorkspaceRuntimeInput) {
  const tabs = useWorkspaceTabsRuntime({
    navigation: {
      setActiveTaskConversationId: root.taskRuntimeState.setActiveTaskConversationId,
      setRouteDirect: root.setRouteDirect,
    },
    workspace: { setValue: root.setWorkspace },
  });
  const { activeRepository, activeThread } = selectActiveWorkspace(root.workspace, tabs.activeThreadId);
  const layout = useWorkspaceLayout({
    hasActiveThread: activeThread !== null,
    isLive: root.routeState.isLive,
    workspaceTabs: tabs.workspaceTabs,
  });
  const isFullscreen = useFullscreenState();
  const openThreadWorkspace = useCallback((...args: Parameters<typeof tabs.openThreadWorkspace>): void => {
    layout.setWorkspaceSplit(null);
    layout.setWorkspaceRailVisibility({ sidebarOpen: true, filesPanelOpen: true });
    tabs.openThreadWorkspace(...args);
  }, [layout.setWorkspaceRailVisibility, layout.setWorkspaceSplit, tabs.openThreadWorkspace]);
  useConsoleReadySignal();
  useConsoleGridChrome({
    activeThreadId: tabs.activeThreadId,
    rightPanel: layout.rightPanel,
    rightWidth: layout.rightWidth,
    route: root.route,
    sidebarOpen: layout.sidebarOpen,
    sidebarWidth: layout.sidebarWidth,
  });

  return { ...tabs, ...layout, openThreadWorkspace, activeRepository, activeThread, isFullscreen };
}
