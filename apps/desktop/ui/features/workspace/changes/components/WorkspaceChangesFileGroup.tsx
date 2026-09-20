import type { JSX, ReactNode } from 'react';

import type { ChangeEntry } from '../../../../entities/workspace/model/files.js';
import { ChevronDownGlyph, ChevronRightGlyph, FolderGlyph } from '../../../../components/icons/index.js';
import { Icon } from '@astryxdesign/core/Icon';

import {
  workspaceChangeFolderName,
  type VisibleWorkspaceChange,
  type WorkspaceChangesTreeNode,
} from '../model/visible-changes.js';

export interface WorkspaceChangeStatus {
  label: string;
  className: string;
}

export interface WorkspaceChangesFileTreeRowsProps {
  nodes: readonly WorkspaceChangesTreeNode[];
  depth?: number;
  reviewCountsByPath: Readonly<Record<string, number>>;
  isFolderCollapsed: (folder: string) => boolean;
  onToggleFolder: (folder: string) => void;
  onOpenChange: (change: VisibleWorkspaceChange) => void;
  onOpenReviewPath: (path: string) => void;
  renderFolderIcon: (name: string, expanded: boolean) => ReactNode;
  renderFileIcon: (name: string) => ReactNode;
  visibleStatus: (status: ChangeEntry['status']) => WorkspaceChangeStatus;
}

/** Recursively renders directory tree rows with true hierarchical indentation. */
export function WorkspaceChangesFileTreeRows({
  nodes,
  depth = 0,
  reviewCountsByPath,
  isFolderCollapsed,
  onToggleFolder,
  onOpenChange,
  onOpenReviewPath,
  renderFolderIcon,
  renderFileIcon,
  visibleStatus,
}: WorkspaceChangesFileTreeRowsProps): JSX.Element {
  return (
    <>
      {nodes.map((node) => {
        if (node.kind === 'folder') {
          const collapsed = isFolderCollapsed(node.path);
          return (
            <div key={`folder:${node.path}`}>
              <button
                type="button"
                title={node.path}
                onClick={() => onToggleFolder(node.path)}
                className="flex w-full items-center gap-2 rounded-sm py-1.5 pr-2 text-left text-[13px] font-medium text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:underline"
                style={{ paddingLeft: 8 + depth * 14 }}
                aria-expanded={!collapsed}
              >
                <span className="flex w-3 shrink-0 justify-center">
                  <Icon icon={collapsed ? ChevronRightGlyph : ChevronDownGlyph} size="xsm" color="inherit" />
                </span>
                {renderFolderIcon(node.name, !collapsed) ?? <Icon icon={FolderGlyph} size="xsm" color="inherit" />}
                <span className="min-w-0 truncate">{node.name}</span>
              </button>
              {!collapsed && (
                <WorkspaceChangesFileTreeRows
                  nodes={node.children}
                  depth={depth + 1}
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
          );
        }

        return (
          <WorkspaceChangesFileRow
            key={`${node.change.source}:${node.change.path}`}
            change={node.change}
            depth={depth}
            reviewCount={reviewCountsByPath[node.change.path] ?? 0}
            onOpenChange={onOpenChange}
            onOpenReviewPath={onOpenReviewPath}
            renderFileIcon={renderFileIcon}
            visibleStatus={visibleStatus}
          />
        );
      })}
    </>
  );
}

export interface WorkspaceChangesFileRowProps {
  change: VisibleWorkspaceChange;
  depth?: number;
  folder?: string;
  reviewCount: number;
  onOpenChange: (change: VisibleWorkspaceChange) => void;
  onOpenReviewPath: (path: string) => void;
  renderFileIcon: (name: string) => ReactNode;
  visibleStatus: (status: ChangeEntry['status']) => WorkspaceChangeStatus;
}

/** A row has independent keyboard destinations for its file and review notes. */
export function WorkspaceChangesFileRow({
  change,
  depth,
  folder,
  reviewCount,
  onOpenChange,
  onOpenReviewPath,
  renderFileIcon,
  visibleStatus,
}: WorkspaceChangesFileRowProps): JSX.Element {
  const status = visibleStatus(change.status);
  const effectiveDepth = depth ?? (folder === '.' ? 0 : 1);
  return (
    <div
      className="group/change flex w-full items-center gap-2 rounded-sm py-1.5 pr-2 text-[13px] text-foreground hover:bg-muted"
      style={{ paddingLeft: 23 + effectiveDepth * 14 }}
    >
      <button
        type="button"
        onClick={() => onOpenChange(change)}
        className="flex min-w-0 flex-1 items-center gap-2 text-left outline-none focus-visible:underline"
      >
        <span className="flex w-4 shrink-0 justify-center">{renderFileIcon(change.title)}</span>
        <span className="min-w-0 truncate">{change.title}</span>
      </button>
      {reviewCount > 0 && (
        <button
          type="button"
          aria-label={`${reviewCount} AI review comment${reviewCount === 1 ? '' : 's'} on ${change.path}`}
          onClick={() => onOpenReviewPath(change.path)}
          className="shrink-0 rounded-compact-control px-1 type-micro text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:text-foreground"
        >
          {reviewCount}
        </button>
      )}
      <span className={`shrink-0 font-medium ${status.className}`}>{status.label}</span>
    </div>
  );
}

export interface WorkspaceChangesFileGroupProps {
  folder: string;
  entries: readonly VisibleWorkspaceChange[];
  collapsed: boolean;
  reviewCountsByPath: Readonly<Record<string, number>>;
  onToggle: () => void;
  onOpenChange: (change: VisibleWorkspaceChange) => void;
  onOpenReviewPath: (path: string) => void;
  renderFolderIcon: (name: string, expanded: boolean) => ReactNode;
  renderFileIcon: (name: string) => ReactNode;
  visibleStatus: (status: ChangeEntry['status']) => WorkspaceChangeStatus;
}

/** Renders one pre-grouped folder of working-tree changes without owning state. */
export function WorkspaceChangesFileGroup({
  folder,
  entries,
  collapsed,
  reviewCountsByPath,
  onToggle,
  onOpenChange,
  onOpenReviewPath,
  renderFolderIcon,
  renderFileIcon,
  visibleStatus,
}: WorkspaceChangesFileGroupProps): JSX.Element {
  const name = workspaceChangeFolderName(folder);
  return (
    <section>
      {folder !== '.' && (
        <button
          type="button"
          title={folder}
          onClick={onToggle}
          className="flex w-full items-center gap-2 rounded-sm py-1.5 pr-2 text-left text-[13px] font-medium text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:underline"
          style={{ paddingLeft: 24 }}
          aria-expanded={!collapsed}
        >
          <span className="flex w-3 shrink-0 justify-center">
            <Icon icon={collapsed ? ChevronRightGlyph : ChevronDownGlyph} size="xsm" color="inherit" />
          </span>
          {renderFolderIcon(name, !collapsed) ?? <Icon icon={FolderGlyph} size="xsm" color="inherit" />}
          <span className="min-w-0 truncate">{name}</span>
        </button>
      )}
      {!collapsed && entries.map((change) => (
        <WorkspaceChangesFileRow
          key={`${change.source}:${change.path}`}
          change={change}
          folder={folder}
          reviewCount={reviewCountsByPath[change.path] ?? 0}
          onOpenChange={onOpenChange}
          onOpenReviewPath={onOpenReviewPath}
          renderFileIcon={renderFileIcon}
          visibleStatus={visibleStatus}
        />
      ))}
    </section>
  );
}
