import { useCallback, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { createUntitledChat } from '../../../entities/workspace-tab/model/chat-tabs.js';
import { findArtifactTab, openArtifactTab, updateArtifactTab } from '../../../entities/workspace-tab/model/artifact-tabs.js';
import type { ArtifactWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import type { WorkspaceSplit, WorkspaceRailVisibility } from '../../workspace/public.js';

export interface ArtifactPlacementOptions {
  activeThreadId: string | null;
  activeThreadIdRef?: { current: string | null };
  updateWorkspaceTabsForThread?: (threadId: string, update: (state: WorkspaceTabsState) => WorkspaceTabsState) => void;
  setRouteDirect: (route: string) => void;
  setWorkspaceRailVisibility: Dispatch<SetStateAction<WorkspaceRailVisibility>>;
  setWorkspaceSplit: Dispatch<SetStateAction<WorkspaceSplit | null>>;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
  workspaceTabsRef: { current: WorkspaceTabsState };
}

function openWithCurrentMetadata(state: WorkspaceTabsState, tab: ArtifactWorkspaceTab): WorkspaceTabsState {
  const existing = findArtifactTab(state, tab.threadId, tab.artifactId);
  return updateArtifactTab(openArtifactTab(state, existing ?? tab), existing?.id ?? tab.id, {
    title: tab.title, slug: tab.slug, artifactId: tab.artifactId, draft: tab.draft ?? false,
  });
}

function needsPrimary(state: WorkspaceTabsState): boolean {
  return !state.activeId || !state.tabs.some(tab => !['canvas', 'browser', 'artifact'].includes(tab.kind));
}

/** Place an artifact beside its chat; late completions update the captured owner's cache only. */
export function useArtifactPlacement(latest: RefObject<ArtifactPlacementOptions>) {
  return useCallback((tab: ArtifactWorkspaceTab): string => {
    const current = latest.current;
    const owner = current.activeThreadIdRef ? current.activeThreadIdRef.current : current.activeThreadId;
    if (owner !== tab.threadId) {
      let tabId = tab.id;
      current.updateWorkspaceTabsForThread?.(tab.threadId, (state) => {
        const opened = openWithCurrentMetadata(state, tab);
        tabId = opened.activeId;
        return { ...opened, activeId: state.activeId };
      });
      return tabId;
    }
    const tabId = findArtifactTab(current.workspaceTabsRef.current, tab.threadId, tab.artifactId)?.id ?? tab.id;
    const seed = needsPrimary(current.workspaceTabsRef.current) ? createUntitledChat(tab.threadId) : null;
    const update = (state: WorkspaceTabsState): WorkspaceTabsState => {
      const seeded = seed && needsPrimary(state) ? { tabs: [...state.tabs, seed], activeId: seed.id } : state;
      const opened = openWithCurrentMetadata(seeded, tab);
      return opened.activeId === seeded.activeId ? opened : { ...opened, activeId: seeded.activeId };
    };
    current.workspaceTabsRef.current = update(current.workspaceTabsRef.current);
    current.setWorkspaceTabs(update);
    current.setWorkspaceSplit({ tabId, side: 'right', group: 'artifact' });
    current.setWorkspaceRailVisibility({ sidebarOpen: false, filesPanelOpen: false });
    current.setRouteDirect('live');
    return tabId;
  }, [latest]);
}
