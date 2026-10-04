import type { ReactNode } from 'react';
import { Icon } from '@astryxdesign/core/Icon';

import { FolderGlyph } from '../../../components/icons/index.js';
import { visibleGitStatus } from '../changes/model/visible-git-status.js';
import {
  fileIconName,
  folderIconName,
  iconUrl,
  type IconManifest,
} from '../files/model/material-icons.js';
import { WorkspaceReviewSection } from '../../../features/reviews/public.js';
import type { WorkspaceFileMenuTarget } from '../files/components/WorkspaceFileContextMenu.js';
import { WorkspaceChangesActionBar } from '../changes/components/WorkspaceChangesActionBar.js';
import { WorkspaceChangesFileList } from '../changes/components/WorkspaceChangesFileList.js';
import {
  buildWorkspaceChangesTree,
  visibleWorkspaceChanges,
  type VisibleWorkspaceChange,
} from '../changes/model/visible-changes.js';
import { WorkspaceFileBadge } from '../files/components/WorkspaceFileBadge.js';
import type { WorkspaceEntryActions } from '../files/useWorkspaceEntryActions.js';
import type { WorkspaceFileTree } from '../files/useWorkspaceFileTree.js';
import type { WorkspaceGitChanges } from '../changes/useWorkspaceGitChanges.js';
import type { RightPanelProps } from './model.js';

interface WorkspaceRightPanelChangesProps extends Pick<RightPanelProps,
  'onOpenChange' | 'onOpenUnsavedChange' | 'onOpenWorkspacePath' | 'onRequestReview' | 'repository' | 'rootPath'
  | 'thread' | 'unsavedChanges'
> {
  collapsedChangeFolders: Record<string, boolean>;
  entryActions: WorkspaceEntryActions;
  fileTree: WorkspaceFileTree<IconManifest>;
  gitChanges: WorkspaceGitChanges;
  rootLabel: string;
  sectionCollapsed: boolean;
  tabIsChanges: boolean;
  toggleChangeFolder: (folder: string) => void;
  toggleSection: () => void;
}

/** The changed files, the newest review of them, and the Review and pull request actions. */
export function WorkspaceRightPanelChanges({
  collapsedChangeFolders, entryActions, fileTree, gitChanges, onOpenChange,
  onOpenUnsavedChange, onOpenWorkspacePath, onRequestReview, repository, rootLabel, rootPath,
  sectionCollapsed, tabIsChanges, thread, toggleChangeFolder, toggleSection, unsavedChanges,
}: WorkspaceRightPanelChangesProps): React.JSX.Element {
  const { changes, changesError, changesLoading, refreshGitChanges } = gitChanges;

  const visibleChanges = tabIsChanges ? visibleWorkspaceChanges(unsavedChanges, changes) : [];
  const openVisibleChange = (change: VisibleWorkspaceChange): void => {
    if (change.source === 'unsaved') { onOpenUnsavedChange(change.change); return; }
    onOpenChange(change.change);
  };
  const rootMenuTarget: WorkspaceFileMenuTarget | null = rootPath
    ? { name: rootLabel, path: rootPath, kind: 'folder', isRoot: true, x: 0, y: 0 } : null;
  const renderFolderIcon = (name: string, expanded: boolean): ReactNode => fileTree.icons ? (
    <img src={iconUrl(folderIconName(fileTree.icons, name, expanded))} alt="" className="h-4 w-4 shrink-0" loading="lazy" decoding="async" />
  ) : <Icon icon={FolderGlyph} size="xsm" color="inherit" />;
  const renderFileIcon = (name: string): ReactNode => fileTree.icons ? (
    <img src={iconUrl(fileIconName(fileTree.icons, name))} alt="" className="h-4 w-4" loading="lazy" decoding="async" />
  ) : <WorkspaceFileBadge />;

  return <div className="flex min-h-0 flex-1 flex-col">
    <WorkspaceChangesFileList rootPath={rootPath} rootLabel={rootLabel}
      tree={buildWorkspaceChangesTree(visibleChanges)} loading={changesLoading} error={changesError}
      sectionCollapsed={sectionCollapsed}
      onToggleSection={toggleSection}
      onRootContextMenu={rootMenuTarget ? (event) => entryActions.openFileMenu(event, rootMenuTarget) : undefined}
      onRootKeyDown={rootMenuTarget ? (event) => entryActions.openFileMenuFromKeyboard(event, rootMenuTarget) : undefined} onRefresh={refreshGitChanges}
      isFolderCollapsed={(folder) => collapsedChangeFolders[folder] ?? false}
      onToggleFolder={toggleChangeFolder}
      onOpenChange={openVisibleChange}
      renderFolderIcon={renderFolderIcon} renderFileIcon={renderFileIcon} visibleStatus={visibleGitStatus} />
    <WorkspaceReviewSection repositoryId={repository?.id ?? null} threadId={thread?.id ?? null}
      onOpenPath={onOpenWorkspacePath} />
    <WorkspaceChangesActionBar onReview={onRequestReview} />
  </div>;
}
