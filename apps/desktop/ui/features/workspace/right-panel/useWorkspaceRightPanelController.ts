import { useEffect, useRef, useState } from 'react';

import type { WorkspaceRailTab } from '../rail/model.js';
import { useWorkspaceFileTree, type WorkspaceFileTree } from '../files/useWorkspaceFileTree.js';
import { useWorkspaceFileSearch, type WorkspaceFileSearch } from '../files/useWorkspaceFileSearch.js';
import { useWorkspaceEntryActions, type WorkspaceEntryActions } from '../files/useWorkspaceEntryActions.js';
import { loadIconManifest, type IconManifest } from '../files/model/material-icons.js';
import type { RightPanelProps } from './model.js';

type UseWorkspaceRightPanelControllerOptions = Pick<RightPanelProps,
  'filesVersion' | 'getWorkspaceEntryStatus' | 'gitChangesRequest' | 'onOpenFile'
  | 'onOpenTerminal' | 'onWorkspaceEntryRenamed' | 'onWorkspaceEntryTrashed' | 'onWorkspaceFilesChanged'
  | 'rootPath' | 'thread'
>;

export interface WorkspaceRightPanelController {
  entryActions: WorkspaceEntryActions;
  fileTree: WorkspaceFileTree<IconManifest>;
  fileSearch: WorkspaceFileSearch;
  sectionCollapsed: boolean;
  tab: WorkspaceRailTab;
  toggleSection: () => void;
  selectRailDestination: (id: WorkspaceRailTab) => void;
}

/** Coordinates right-rail destinations and one-shot requests without owning a global workspace store. */
export function useWorkspaceRightPanelController({
  filesVersion,
  getWorkspaceEntryStatus,
  gitChangesRequest = 0,
  onOpenFile,
  onOpenTerminal,
  onWorkspaceEntryRenamed,
  onWorkspaceEntryTrashed,
  onWorkspaceFilesChanged,
  rootPath,
  thread,
}: UseWorkspaceRightPanelControllerOptions): WorkspaceRightPanelController {
  const [tab, setTab] = useState<WorkspaceRailTab>('all');
  const [collapsedSections, setCollapsedSections] = useState<Record<WorkspaceRailTab, boolean>>({
    all: false, changes: false, sessions: false,
  });
  const handledGitChangesRequest = useRef(0);

  const fileSearch = useWorkspaceFileSearch({ enabled: tab === 'all', filesVersion, rootPath });
  const fileTree = useWorkspaceFileTree<IconManifest>({ filesVersion, loadIconManifest, rootPath });
  useEffect(() => {
    if (gitChangesRequest === 0 || gitChangesRequest === handledGitChangesRequest.current) return;
    handledGitChangesRequest.current = gitChangesRequest;
    setTab('changes');
  }, [gitChangesRequest]);
  const entryActions = useWorkspaceEntryActions({
    activeThread: thread, filesVersion, getWorkspaceEntryStatus, onOpenFile, onOpenTerminal,
    onWorkspaceEntryRenamed, onWorkspaceEntryTrashed, onWorkspaceFilesChanged, rootPath,
  });
  const selectRailDestination = (id: WorkspaceRailTab): void => {
    setTab(id);
  };
  const toggleSection = (): void => {
    setCollapsedSections((current) => ({ ...current, [tab]: !current[tab] }));
  };

  return {
    entryActions, fileSearch, fileTree,
    sectionCollapsed: collapsedSections[tab], tab,
    toggleSection, selectRailDestination,
  };
}
