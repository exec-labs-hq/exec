import {
  useMemo,
  type JSX,
  type KeyboardEventHandler,
  type MouseEventHandler,
  type ReactNode,
} from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import type { ChangeEntry } from '../../../../entities/workspace/model/files.js';
import { ChevronDownGlyph, ChevronRightGlyph, FolderGlyph, RefreshGlyph } from '../../../../components/icons/index.js';
import { LoadingIndicator } from '../../../../components/LoadingIndicator.js';
import {
  buildWorkspaceChangesTree,
  type VisibleWorkspaceChange,
  type WorkspaceChangesTreeNode,
} from '../model/visible-changes.js';
import {
  WorkspaceChangesFileTreeRows,
  type WorkspaceChangeStatus,
} from './WorkspaceChangesFileGroup.js';

export interface WorkspaceChangesFileListProps {
  rootPath: string | null;
  rootLabel: string;
  groups?: Readonly<Record<string, readonly VisibleWorkspaceChange[]>>;
  tree?: readonly WorkspaceChangesTreeNode[];
  loading: boolean;
  error: string | null;
  sectionCollapsed: boolean;
  reviewCountsByPath: Readonly<Record<string, number>>;
  onToggleSection: () => void;
  onRootContextMenu?: MouseEventHandler<HTMLButtonElement>;
  onRootKeyDown?: KeyboardEventHandler<HTMLButtonElement>;
  onRefresh: () => void;
  isFolderCollapsed: (folder: string) => boolean;
  onToggleFolder: (folder: string) => void;
  onOpenChange: (change: VisibleWorkspaceChange) => void;
  onOpenReviewPath: (path: string) => void;
  renderFolderIcon: (name: string, expanded: boolean) => ReactNode;
  renderFileIcon: (name: string) => ReactNode;
  visibleStatus: (status: ChangeEntry['status']) => WorkspaceChangeStatus;
}

/** Presents current working-tree rows while the RightPanel owns their lifecycle. */
export function WorkspaceChangesFileList({
  rootPath,
  rootLabel,
  groups,
  tree,
  loading,
  error,
  sectionCollapsed,
  reviewCountsByPath,
  onToggleSection,
  onRootContextMenu,
  onRootKeyDown,
  onRefresh,
  isFolderCollapsed,
  onToggleFolder,
  onOpenChange,
  onOpenReviewPath,
  renderFolderIcon,
  renderFileIcon,
  visibleStatus,
}: WorkspaceChangesFileListProps): JSX.Element {
  const treeNodes = useMemo(() => {
    if (tree) return tree;
    if (groups) {
      const allChanges = Object.values(groups).flat();
      return buildWorkspaceChangesTree(allChanges);
    }
    return [];
  }, [tree, groups]);

  const empty = treeNodes.length === 0;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
      {loading && empty ? (
        <LoadingIndicator label="Loading changes" className="px-2 py-2 text-[13px] text-muted-foreground" />
      ) : error && empty ? (
        <p className="px-2 py-2 text-[13px] text-danger" role="alert">{error}</p>
      ) : empty ? (
        <div className="grid min-h-40 place-items-center text-center text-[13px] text-muted-foreground">
          <span>No changes in this worktree.</span>
        </div>
      ) : (
        <div className="flex flex-col">
          <div className="flex items-center gap-1">
            <button
              type="button"
              title={rootPath ?? rootLabel}
              onClick={onToggleSection}
              onContextMenu={onRootContextMenu}
              onKeyDown={onRootKeyDown}
              className="flex min-w-0 flex-1 items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[13px] font-medium text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
              aria-expanded={!sectionCollapsed}
            >
              <span className="flex w-3 shrink-0 justify-center">
                <Icon icon={sectionCollapsed ? ChevronRightGlyph : ChevronDownGlyph} size="xsm" color="inherit" />
              </span>
              <Icon icon={FolderGlyph} size="xsm" color="inherit" />
              <span className="truncate">{rootLabel}</span>
            </button>
            <Tooltip content="Refresh working tree" hasHoverIndication={false}>
              <button
                type="button"
                aria-label="Refresh working tree"
                onClick={onRefresh}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground"
              >
                {loading
                  ? <LoadingIndicator size="sm" label="Refreshing working tree" visuallyHidden />
                  : <Icon icon={RefreshGlyph} size="xsm" color="inherit" />}
              </button>
            </Tooltip>
          </div>
          {!sectionCollapsed && (
            <WorkspaceChangesFileTreeRows
              nodes={treeNodes}
              depth={0}
              reviewCountsByPath={reviewCountsByPath}
              isFolderCollapsed={isFolderCollapsed}
              onToggleFolder={onToggleFolder}
              onOpenChange={onOpenChange}
              onOpenReviewPath={onOpenReviewPath}
              renderFolderIcon={renderFolderIcon}
              renderFileIcon={renderFileIcon}
              visibleStatus={visibleStatus}
            />
          )}
        </div>
      )}
    </div>
  );
}
