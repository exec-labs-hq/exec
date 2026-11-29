import { Fragment } from 'react';
import type {
  JSX,
  KeyboardEvent,
  MouseEvent,
  ReactNode,
} from 'react';
import { Icon } from '@astryxdesign/core/Icon';

import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { ChevronDownGlyph, ChevronRightGlyph, FolderGlyph } from '../../../../components/icons/index.js';
import { LoadingIndicator } from '../../../../components/LoadingIndicator.js';
import { formatHostDisplayPath } from '../../../../entities/ssh-host/public.js';
import { workspaceTreePathKey, type WorkspaceFileTreeNode } from '../model/file-tree.js';

export interface WorkspaceFileTreeProps {
  rootPath: string | null;
  rootLabel: string;
  tree: readonly WorkspaceFileTreeNode[];
  loading: boolean;
  error: string | null;
  collapsed: boolean;
  activeFilePath?: string;
  resourceTitles?: ReadonlyMap<string, string>;
  hasRootMenu: boolean;
  onToggleRoot: () => void;
  onRootContextMenu: (event: MouseEvent<HTMLButtonElement>) => void;
  onRootKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
  onToggleFolder: (folder: WorkspaceFileTreeNode) => void;
  onOpenFile: (file: WorkspaceFileTreeNode) => void;
  onFileContextMenu: (event: MouseEvent<HTMLButtonElement>, file: WorkspaceFileTreeNode) => void;
  onFileKeyDown: (event: KeyboardEvent<HTMLButtonElement>, file: WorkspaceFileTreeNode) => void;
  renderFolderIcon: (name: string, expanded: boolean) => ReactNode;
  renderFileIcon: (name: string, badge?: string) => ReactNode;
}

/** Presents lazy file-tree data while the RightPanel owns reads and actions. */
export function WorkspaceFileTree({
  rootPath,
  rootLabel,
  tree,
  loading,
  error,
  collapsed,
  activeFilePath,
  resourceTitles,
  hasRootMenu,
  onToggleRoot,
  onRootContextMenu,
  onRootKeyDown,
  onToggleFolder,
  onOpenFile,
  onFileContextMenu,
  onFileKeyDown,
  renderFolderIcon,
  renderFileIcon,
}: WorkspaceFileTreeProps): JSX.Element {
  return (
    <div className="flex flex-col">
      <button
        type="button"
        title={(rootPath ? formatHostDisplayPath(rootPath) : null) || rootLabel}
        onClick={onToggleRoot}
        onContextMenu={hasRootMenu ? onRootContextMenu : undefined}
        onKeyDown={hasRootMenu ? onRootKeyDown : undefined}
        className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[13px] font-medium text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground"
        aria-expanded={!collapsed}
      >
        <span className="flex w-3 shrink-0 justify-center">
          <Icon icon={collapsed ? ChevronRightGlyph : ChevronDownGlyph} size="xsm" color="inherit" />
        </span>
        <Icon icon={FolderGlyph} size="xsm" color="inherit" />
        <span className="truncate">{rootLabel}</span>
      </button>
      {!collapsed && (
        loading ? (
          <LoadingIndicator label="Loading files" className="px-2 py-2 text-[13px] text-muted-foreground" />
        ) : error ? (
          <>
            <ErrorNotice title={error} />
            <p className="px-2 py-2 text-[13px] text-muted-foreground">Files unavailable.</p>
          </>
        ) : tree.length === 0 ? (
          <p className="px-2 py-2 text-[13px] text-muted-foreground">
            {rootPath ? 'This worktree is empty.' : 'Files appear here once a repository is connected.'}
          </p>
        ) : (
          <WorkspaceFileTreeRows
            nodes={tree}
            depth={0}
            activeFilePath={activeFilePath}
            resourceTitles={resourceTitles}
            onToggleFolder={onToggleFolder}
            onOpenFile={onOpenFile}
            onFileContextMenu={onFileContextMenu}
            onFileKeyDown={onFileKeyDown}
            renderFolderIcon={renderFolderIcon}
            renderFileIcon={renderFileIcon}
          />
        )
      )}
    </div>
  );
}

interface WorkspaceFileTreeRowsProps {
  nodes: readonly WorkspaceFileTreeNode[];
  depth: number;
  activeFilePath?: string;
  resourceTitles?: ReadonlyMap<string, string>;
  onToggleFolder: (folder: WorkspaceFileTreeNode) => void;
  onOpenFile: (file: WorkspaceFileTreeNode) => void;
  onFileContextMenu: (event: MouseEvent<HTMLButtonElement>, file: WorkspaceFileTreeNode) => void;
  onFileKeyDown: (event: KeyboardEvent<HTMLButtonElement>, file: WorkspaceFileTreeNode) => void;
  renderFolderIcon: (name: string, expanded: boolean) => ReactNode;
  renderFileIcon: (name: string, badge?: string) => ReactNode;
}

function WorkspaceFileTreeRows({
  nodes,
  depth,
  activeFilePath,
  resourceTitles,
  onToggleFolder,
  onOpenFile,
  onFileContextMenu,
  onFileKeyDown,
  renderFolderIcon,
  renderFileIcon,
}: WorkspaceFileTreeRowsProps): JSX.Element {
  return (
    <>
      {nodes.map((node) => node.kind === 'folder' ? (
        <Fragment key={node.path}>
          <button
            type="button"
            onClick={() => onToggleFolder(node)}
            onContextMenu={(event) => onFileContextMenu(event, node)}
            onKeyDown={(event) => onFileKeyDown(event, node)}
            className="flex w-full items-center gap-2 rounded-sm py-[5px] pr-2 text-left text-[13px] text-foreground interactive-surface"
            style={{ paddingLeft: 8 + depth * 14 }}
            aria-expanded={node.expanded}
          >
            <span className="flex w-3 shrink-0 justify-center text-muted-foreground">
              {node.loading
                ? <LoadingIndicator size="sm" label={`Loading ${node.name}`} visuallyHidden />
                : <Icon icon={node.expanded ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" />}
            </span>
            {renderFolderIcon(node.name, !!node.expanded)}
            <span className="truncate">{resourceTitles?.get(workspaceTreePathKey(node.path)) || node.name}</span>
          </button>
          {node.expanded && (
            <WorkspaceFileTreeRows
              nodes={node.children ?? []}
              depth={depth + 1}
              activeFilePath={activeFilePath}
              resourceTitles={resourceTitles}
              onToggleFolder={onToggleFolder}
              onOpenFile={onOpenFile}
              onFileContextMenu={onFileContextMenu}
              onFileKeyDown={onFileKeyDown}
              renderFolderIcon={renderFolderIcon}
              renderFileIcon={renderFileIcon}
            />
          )}
        </Fragment>
      ) : (
        <button
          type="button"
          key={node.path}
          onClick={() => onOpenFile(node)}
          onContextMenu={(event) => onFileContextMenu(event, node)}
          onKeyDown={(event) => onFileKeyDown(event, node)}
          className={'flex w-full items-center gap-2.5 rounded-sm py-[5px] pr-2 text-left text-[13px] text-foreground ' +
            (activeFilePath === node.path ? 'bg-accent' : 'interactive-surface')}
          style={{ paddingLeft: 23 + depth * 14 }}
        >
          <span className="flex w-4 justify-center">{renderFileIcon(node.name, node.badge)}</span>
          <span className="truncate">{node.name}</span>
        </button>
      ))}
    </>
  );
}
