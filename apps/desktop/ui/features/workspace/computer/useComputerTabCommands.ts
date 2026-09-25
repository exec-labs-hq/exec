import { useCallback, useEffect, type Dispatch, type SetStateAction } from 'react';
import { createUntitledChat } from '../../../entities/workspace-tab/model/chat-tabs.js';
import { newComputerTab } from '../../../entities/workspace-tab/model/computer-tabs.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import type { ComputerWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import { onComputerOpenRequest } from '../../../platform/tauri/computer.js';

type WorkspaceSplit = {
  tabId: string;
  side: 'left' | 'right';
};

type WorkspaceRailVisibility = {
  sidebarOpen: boolean;
  filesPanelOpen: boolean;
};

interface UseComputerTabCommandsOptions {
  activeThreadId: string | null;
  setRouteDirect: (route: string) => void;
  setWorkspaceRailVisibility: Dispatch<SetStateAction<WorkspaceRailVisibility>>;
  setWorkspaceSplit: Dispatch<SetStateAction<WorkspaceSplit | null>>;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
  workspaceTabsRef: { current: WorkspaceTabsState };
}

/**
 * Open the computer mirror as a right split that takes 60% of the canvas.
 *
 * The mirror opens on the right; the person's existing work stays on the left
 * and keeps focus. Both outer rails collapse to give the mirror maximum room.
 * Exec drives a single agent display, so a later open request retargets the
 * existing mirror tab instead of stacking duplicate views of the same screen.
 */
export function useComputerTabCommands({
  activeThreadId,
  setRouteDirect,
  setWorkspaceRailVisibility,
  setWorkspaceSplit,
  setWorkspaceTabs,
  workspaceTabsRef,
}: UseComputerTabCommandsOptions): {
  createComputerTab: (targetApp?: string, streamUrl?: string, agentName?: string) => string;
} {
  const createComputerTab = useCallback(
    (targetApp?: string, streamUrl?: string, agentName?: string): string => {
      const existing = workspaceTabsRef.current.tabs.find(
        (tab): tab is ComputerWorkspaceTab => tab.kind === 'computer',
      );
      const computerTab = existing
        ? { ...existing, ...newComputerTab(targetApp, streamUrl, agentName), id: existing.id }
        : newComputerTab(targetApp, streamUrl, agentName);
      const seed =
        workspaceTabsRef.current.tabs.length === 0
          ? createUntitledChat(activeThreadId)
          : null;

      setWorkspaceTabs((current) => {
        if (existing) {
          return {
            ...current,
            tabs: current.tabs.map((tab) => (tab.id === existing.id ? computerTab : tab)),
          };
        }
        const withLeft =
          seed && current.tabs.length === 0
            ? { tabs: [seed], activeId: seed.id }
            : current;
        const leftActiveId = withLeft.activeId || computerTab.id;
        return { tabs: [...withLeft.tabs, computerTab], activeId: leftActiveId };
      });

      setWorkspaceSplit({ tabId: computerTab.id, side: 'right' });
      setWorkspaceRailVisibility({ sidebarOpen: false, filesPanelOpen: false });
      setRouteDirect('live');
      return computerTab.id;
    },
    [
      activeThreadId,
      setRouteDirect,
      setWorkspaceRailVisibility,
      setWorkspaceSplit,
      setWorkspaceTabs,
      workspaceTabsRef,
    ],
  );

  useEffect(() => {
    let mounted = true;
    let unlisten: (() => void) | undefined;
    void onComputerOpenRequest((payload) => {
      createComputerTab(payload.targetApp, payload.streamUrl, payload.agentName);
    }).then((stop) => {
      if (mounted) unlisten = stop;
      else stop();
    });

    return () => {
      mounted = false;
      unlisten?.();
    };
  }, [createComputerTab]);

  return { createComputerTab };
}
