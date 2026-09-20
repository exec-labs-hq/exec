import { useEffect, useRef, useState } from 'react';

import type { Thread } from '../../../entities/workspace/model/workspace.js';
import type { WorkspaceRailTab } from '../rail/model.js';
import { useWorkspaceFileTree, type WorkspaceFileTree } from '../files/useWorkspaceFileTree.js';
import { useWorkspaceFileSearch, type WorkspaceFileSearch } from '../files/useWorkspaceFileSearch.js';
import { useWorkspaceEntryActions, type WorkspaceEntryActions } from '../files/useWorkspaceEntryActions.js';
import { useWorkspaceGitChanges, type WorkspaceGitChanges } from '../changes/useWorkspaceGitChanges.js';
import { loadIconManifest, type IconManifest } from '../files/model/material-icons.js';
import type { RightPanelProps } from './model.js';

type UseWorkspaceRightPanelControllerOptions = Pick<RightPanelProps,
  'activePlanId' | 'filesVersion' | 'getWorkspaceEntryStatus' | 'gitChangesRequest' | 'onOpenFile'
  | 'onOpenTerminal' | 'onWorkspaceEntryRenamed' | 'onWorkspaceEntryTrashed' | 'onWorkspaceFilesChanged'
  | 'rootPath' | 'thread' | 'changesVersion'
>;

export interface WorkspaceRightPanelController {
  collapsedChangeFolders: Record<string, boolean>;
  entryActions: WorkspaceEntryActions;
  fileTree: WorkspaceFileTree<IconManifest>;
  fileSearch: WorkspaceFileSearch;
  gitChanges: WorkspaceGitChanges;
  sectionCollapsed: boolean;
  setPlanView: (view: 'inspector' | 'list') => void;
  tab: WorkspaceRailTab;
  toggleChangeFolder: (folder: string) => void;
  toggleSection: () => void;
  planView: 'inspector' | 'list';
  selectRailDestination: (id: WorkspaceRailTab) => void;
}

/** Coordinates right-rail destinations and one-shot requests without owning a global workspace store. */
export function useWorkspaceRightPanelController({
  activePlanId,
  changesVersion,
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
  const [planView, setPlanView] = useState<'inspector' | 'list'>('list');
  const [collapsedSections, setCollapsedSections] = useState<Record<WorkspaceRailTab, boolean>>({
    all: false, changes: false, sessions: false, plan: false,
  });
  const [collapsedChangeFolders, setCollapsedChangeFolders] = useState<Record<string, boolean>>({});
  const handledGitChangesRequest = useRef(0);

  useEffect(() => {
    if (!activePlanId) { setPlanView('list'); return; }
    setTab('plan');
    setPlanView('inspector');
  }, [activePlanId]);
  const fileSearch = useWorkspaceFileSearch({ enabled: tab === 'all', filesVersion, rootPath });
  const fileTree = useWorkspaceFileTree<IconManifest>({ filesVersion, loadIconManifest, rootPath });
  useEffect(() => {
    if (gitChangesRequest === 0 || gitChangesRequest === handledGitChangesRequest.current) return;
    handledGitChangesRequest.current = gitChangesRequest;
    setTab('changes');
  }, [gitChangesRequest]);
  useEffect(() => {
    setCollapsedChangeFolders({});
  }, [thread?.id]);
  const gitChanges = useWorkspaceGitChanges({ changesVersion, enabled: tab === 'changes', rootPath });
  useEffect(() => { setCollapsedChangeFolders({}); }, [rootPath, tab]);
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
  const toggleChangeFolder = (folder: string): void => {
    setCollapsedChangeFolders((current) => ({ ...current, [folder]: !current[folder] }));
  };

  return {
    collapsedChangeFolders, entryActions, fileSearch, fileTree, gitChanges,
    sectionCollapsed: collapsedSections[tab], setPlanView, tab,
    toggleChangeFolder, toggleSection, planView, selectRailDestination,
  };
}
