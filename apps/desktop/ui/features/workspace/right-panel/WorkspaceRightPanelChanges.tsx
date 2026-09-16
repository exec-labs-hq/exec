import { useMemo, type ReactNode } from 'react';
import { Icon } from '@astryxdesign/core/Icon';

import { FolderGlyph } from '../../../components/icons/index.js';
import { visibleGitStatus } from '../changes/model/visible-git-status.js';
import {
  fileIconName,
  folderIconName,
  iconUrl,
  type IconManifest,
} from '../files/model/material-icons.js';
import type { WorkspaceFileMenuTarget } from '../files/components/WorkspaceFileContextMenu.js';
import {
  WorkspaceReviewRail,
  canStartReview,
  reviewFindingGroupContext,
  startWorkspaceReview,
  type WorkspaceReview,
} from '../../../features/reviews/public.js';
import { WorkspaceChangesActionBar } from '../changes/components/WorkspaceChangesActionBar.js';
import { WorkspaceChangesFileList } from '../changes/components/WorkspaceChangesFileList.js';
import { groupVisibleWorkspaceChanges, visibleWorkspaceChanges, type VisibleWorkspaceChange } from '../changes/model/visible-changes.js';
import { WorkspaceFileBadge } from '../files/components/WorkspaceFileBadge.js';
import type { WorkspaceEntryActions } from '../files/useWorkspaceEntryActions.js';
import type { WorkspaceFileTree } from '../files/useWorkspaceFileTree.js';
import type { WorkspaceGitChanges } from '../changes/useWorkspaceGitChanges.js';
import { WorkspaceRailChangesBranch } from '../rail/WorkspaceRailChangesBranch.js';
import type { WorkspaceRailChangesView } from '../rail/model.js';
import type { RightPanelProps } from './model.js';

interface WorkspaceRightPanelChangesProps extends Pick<RightPanelProps,
  'onAttachReviewContext' | 'onOpenChange' | 'onOpenReviewSettings'
  | 'onOpenUnsavedChange' | 'rootPath' | 'thread' | 'unsavedChanges'
> {
  changesView: WorkspaceRailChangesView;
  collapsedChangeFolders: Record<string, boolean>;
  entryActions: WorkspaceEntryActions;
  fileTree: WorkspaceFileTree<IconManifest>;
  gitChanges: WorkspaceGitChanges;
  onChangesViewChange: (view: WorkspaceRailChangesView) => void;
  onOpenReviewFindingFromController: (group: Parameters<RightPanelProps['onOpenReviewFinding']>[0]['group']) => Promise<void>;
  onReviewFilterPathChange: (path: string | null) => void;
  openingReviewCommentId: string | null;
  reviewFilterPath: string | null;
  reviewFindingOpenError: string | null;
  rootLabel: string;
  sectionCollapsed: boolean;
  tabIsChanges: boolean;
  toggleChangeFolder: (folder: string) => void;
  toggleSection: () => void;
  workspaceReview: WorkspaceReview;
}

/** Changes and review composition, including finding routing scoped to the active worktree. */
export function WorkspaceRightPanelChanges({
  changesView, collapsedChangeFolders, entryActions, fileTree, gitChanges,
  onAttachReviewContext, onChangesViewChange, onOpenChange,
  onOpenReviewFindingFromController, onOpenReviewSettings, onOpenUnsavedChange, onReviewFilterPathChange,
  openingReviewCommentId, reviewFilterPath, reviewFindingOpenError, rootLabel, rootPath, sectionCollapsed,
  tabIsChanges, thread, toggleChangeFolder, toggleSection, unsavedChanges, workspaceReview,
}: WorkspaceRightPanelChangesProps): React.JSX.Element {
  const { changes, changesError, changesLoading, refreshGitChanges } = gitChanges;

  const visibleChanges = tabIsChanges ? visibleWorkspaceChanges(unsavedChanges, changes) : [];
  const savedChangedPaths = useMemo(() => changes.map((change) => change.path), [changes]);
  const reviewIsAction = changesView === 'ai_review' && !!thread?.worktreePath;
  const reviewRunnable = canStartReview(workspaceReview, savedChangedPaths.length) && !workspaceReview.isReviewing;
  const openOrRunReview = (): void => {
    if (!reviewIsAction) { onChangesViewChange('ai_review'); return; }
    startWorkspaceReview(workspaceReview);
  };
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

  return <WorkspaceRailChangesBranch
    showingReview={changesView === 'ai_review'}
    review={<WorkspaceReviewRail review={workspaceReview} hasWorktree={!!thread?.worktreePath}
      changedPaths={savedChangedPaths} hasUnsavedBuffers={unsavedChanges.length > 0} filterPath={reviewFilterPath}
      onClearFilter={() => onReviewFilterPathChange(null)} onOpenFinding={onOpenReviewFindingFromController}
      openingCommentId={openingReviewCommentId} findingOpenError={reviewFindingOpenError}
      onSendToComposer={(findings) => onAttachReviewContext?.(findings.map(reviewFindingGroupContext))}
      onOpenSettings={() => onOpenReviewSettings?.()} onExitReview={() => onChangesViewChange('files')} />}
    files={<WorkspaceChangesFileList rootPath={rootPath} rootLabel={rootLabel}
      groups={groupVisibleWorkspaceChanges(visibleChanges)} loading={changesLoading} error={changesError}
      sectionCollapsed={sectionCollapsed} reviewCountsByPath={workspaceReview.countsByPath}
      onToggleSection={toggleSection}
      onRootContextMenu={rootMenuTarget ? (event) => entryActions.openFileMenu(event, rootMenuTarget) : undefined}
      onRootKeyDown={rootMenuTarget ? (event) => entryActions.openFileMenuFromKeyboard(event, rootMenuTarget) : undefined} onRefresh={refreshGitChanges}
      isFolderCollapsed={(folder) => collapsedChangeFolders[folder] ?? false}
      onToggleFolder={toggleChangeFolder}
      onOpenChange={openVisibleChange} onOpenReviewPath={(path) => { onReviewFilterPathChange(path); onChangesViewChange('ai_review'); }}
      renderFolderIcon={renderFolderIcon} renderFileIcon={renderFileIcon} visibleStatus={visibleGitStatus} />}
    actions={<WorkspaceChangesActionBar isReviewAction={reviewIsAction} isReviewing={workspaceReview.isReviewing}
      isPreparing={workspaceReview.isPreparing} hasLatestReview={!!workspaceReview.latest}
      reviewPressed={changesView === 'ai_review'} reviewDisabled={reviewIsAction && !reviewRunnable} onReview={openOrRunReview} />}
  />;
}
