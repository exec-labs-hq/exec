import { useCallback, useEffect, useRef, useState } from 'react';
import { useUser } from '@clerk/react';

import type { Thread } from '../../../entities/workspace/model/workspace.js';
import { useWorkspaceReview, type WorkspaceReview } from '../../reviews/public.js';
import type { WorkspaceRailChangesView, WorkspaceRailTab } from '../rail/model.js';
import { useWorkspaceFileTree, type WorkspaceFileTree } from '../files/useWorkspaceFileTree.js';
import { useWorkspaceFileSearch, type WorkspaceFileSearch } from '../files/useWorkspaceFileSearch.js';
import { useWorkspaceEntryActions, type WorkspaceEntryActions } from '../files/useWorkspaceEntryActions.js';
import { useWorkspaceGitChanges, type WorkspaceGitChanges } from '../changes/useWorkspaceGitChanges.js';
import { loadIconManifest, type IconManifest } from '../files/model/material-icons.js';
import type { WorkspaceReviewFindingGroup } from '../../../entities/workspace/model/review.js';
import type { RightPanelProps, ReviewFindingOpenRequest } from './model.js';

type UseWorkspaceRightPanelControllerOptions = Pick<RightPanelProps,
  'activePlanId' | 'filesVersion' | 'getWorkspaceEntryStatus' | 'gitChangesRequest' | 'onOpenFile'
  | 'onOpenTerminal' | 'onWorkspaceEntryRenamed' | 'onWorkspaceEntryTrashed' | 'onWorkspaceFilesChanged'
  | 'onOpenReviewFinding' | 'reviewRequest' | 'rootPath' | 'thread' | 'changesVersion'
>;

export interface WorkspaceRightPanelController {
  collapsedChangeFolders: Record<string, boolean>;
  changesView: WorkspaceRailChangesView;
  entryActions: WorkspaceEntryActions;
  fileTree: WorkspaceFileTree<IconManifest>;
  fileSearch: WorkspaceFileSearch;
  gitChanges: WorkspaceGitChanges;
  openReviewFinding: (group: WorkspaceReviewFindingGroup) => Promise<void>;
  openingReviewCommentId: string | null;
  reviewFilterPath: string | null;
  reviewFindingOpenError: string | null;
  sectionCollapsed: boolean;
  setChangesView: (view: WorkspaceRailChangesView) => void;
  setReviewFilterPath: (path: string | null) => void;
  setPlanView: (view: 'inspector' | 'list') => void;
  tab: WorkspaceRailTab;
  toggleChangeFolder: (folder: string) => void;
  toggleSection: () => void;
  planView: 'inspector' | 'list';
  selectRailDestination: (id: WorkspaceRailTab) => void;
  workspaceReview: WorkspaceReview;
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
  onOpenReviewFinding,
  onWorkspaceEntryRenamed,
  onWorkspaceEntryTrashed,
  onWorkspaceFilesChanged,
  reviewRequest = 0,
  rootPath,
  thread,
}: UseWorkspaceRightPanelControllerOptions): WorkspaceRightPanelController {
  const { user } = useUser();
  const [tab, setTab] = useState<WorkspaceRailTab>('all');
  const [planView, setPlanView] = useState<'inspector' | 'list'>('list');
  const [changesView, setChangesView] = useState<WorkspaceRailChangesView>('files');
  const [reviewFilterPath, setReviewFilterPath] = useState<string | null>(null);
  const [collapsedSections, setCollapsedSections] = useState<Record<WorkspaceRailTab, boolean>>({
    all: false, changes: false, sessions: false, plan: false,
  });
  const [collapsedChangeFolders, setCollapsedChangeFolders] = useState<Record<string, boolean>>({});
  const [openingReviewCommentId, setOpeningReviewCommentId] = useState<string | null>(null);
  const [reviewFindingOpenError, setReviewFindingOpenError] = useState<string | null>(null);
  const handledGitChangesRequest = useRef(0);
  const handledReviewRequest = useRef(0);
  const reviewFindingOpenGeneration = useRef(0);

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
    setChangesView('files');
  }, [gitChangesRequest]);
  useEffect(() => {
    if (reviewRequest === 0 || reviewRequest === handledReviewRequest.current) return;
    handledReviewRequest.current = reviewRequest;
    setTab('changes');
    setReviewFilterPath(null);
    setChangesView('ai_review');
  }, [reviewRequest]);
  useEffect(() => {
    setChangesView('files');
    setReviewFilterPath(null);
    reviewFindingOpenGeneration.current += 1;
    setOpeningReviewCommentId(null);
    setReviewFindingOpenError(null);
  }, [thread?.id]);
  const gitChanges = useWorkspaceGitChanges({ changesVersion, enabled: tab === 'changes', rootPath });
  useEffect(() => { setCollapsedChangeFolders({}); }, [rootPath, tab]);
  const entryActions = useWorkspaceEntryActions({
    activeThread: thread, filesVersion, getWorkspaceEntryStatus, onOpenFile, onOpenTerminal,
    onWorkspaceEntryRenamed, onWorkspaceEntryTrashed, onWorkspaceFilesChanged, rootPath,
  });
  const workspaceReview = useWorkspaceReview({
    threadId: thread?.id ?? null,
    userId: user?.id,
    enabled: !!thread?.worktreePath,
  });
  const openReviewFinding = useCallback(async (group: WorkspaceReviewFindingGroup): Promise<void> => {
    const displayed = workspaceReview.displayed;
    if (!thread || !displayed || openingReviewCommentId) return;
    const comment = group.representative;
    const generation = reviewFindingOpenGeneration.current + 1;
    reviewFindingOpenGeneration.current = generation;
    setOpeningReviewCommentId(comment.id);
    setReviewFindingOpenError(null);
    try {
      await onOpenReviewFinding({
        threadId: thread.id, batchId: displayed.id, reviewedTreeOid: displayed.treeOid, comment, group,
      } satisfies ReviewFindingOpenRequest);
    } catch {
      if (generation === reviewFindingOpenGeneration.current) setReviewFindingOpenError("Couldn't open this finding. Try again.");
    } finally {
      if (generation === reviewFindingOpenGeneration.current) setOpeningReviewCommentId(null);
    }
  }, [onOpenReviewFinding, openingReviewCommentId, thread, workspaceReview.displayed]);

  const selectRailDestination = (id: WorkspaceRailTab): void => {
    if (id === 'changes' && tab === 'changes') setChangesView('files');
    setTab(id);
  };
  const toggleSection = (): void => {
    setCollapsedSections((current) => ({ ...current, [tab]: !current[tab] }));
  };
  const toggleChangeFolder = (folder: string): void => {
    setCollapsedChangeFolders((current) => ({ ...current, [folder]: !current[folder] }));
  };

  return {
    changesView, collapsedChangeFolders, entryActions, fileSearch, fileTree, gitChanges, openReviewFinding, openingReviewCommentId,
    reviewFilterPath, reviewFindingOpenError, sectionCollapsed: collapsedSections[tab], setChangesView,
    setPlanView, setReviewFilterPath, tab, toggleChangeFolder, toggleSection, planView, selectRailDestination, workspaceReview,
  };
}
