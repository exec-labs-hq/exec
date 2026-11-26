import { useRef, type ReactNode } from 'react';
import { Icon } from '@astryxdesign/core/Icon';

import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { FolderGlyph } from '../../../components/icons/index.js';
import {
  fileIconName,
  folderIconName,
  iconUrl,
  type IconManifest,
} from '../files/model/material-icons.js';
import type { WorkspaceFileMenuTarget } from '../files/components/WorkspaceFileContextMenu.js';
import { WorkspaceFileBadge } from '../files/components/WorkspaceFileBadge.js';
import { WorkspaceFileSearchControls } from '../files/components/WorkspaceFileSearchControls.js';
import { WorkspaceFileSearchResults } from '../files/components/WorkspaceFileSearchResults.js';
import { WorkspaceFileTree } from '../files/components/WorkspaceFileTree.js';
import type { WorkspaceEntryActions } from '../files/useWorkspaceEntryActions.js';
import type { WorkspaceFileSearch } from '../files/useWorkspaceFileSearch.js';
import type { WorkspaceFileTree as WorkspaceFileTreeState } from '../files/useWorkspaceFileTree.js';
import { workspaceTreePathKey } from '../files/model/file-tree.js';
import type { FileNode } from '../../../entities/workspace/model/files.js';
import { useWorkspaceResourceTitles } from '../files/useWorkspaceResourceTitles.js';
import type { RightPanelProps } from './model.js';

interface WorkspaceRightPanelFilesProps extends Pick<RightPanelProps, 'activeFilePath' | 'onOpenFile' | 'rootPath' | 'thread'> {
  fileTree: WorkspaceFileTreeState<IconManifest>;
  entryActions: WorkspaceEntryActions;
  fileSearch: WorkspaceFileSearch;
  rootLabel: string;
  sectionCollapsed: boolean;
  tabIsFiles: boolean;
  toggleSection: () => void;
}

/** Files destination composition. Its data operations remain in the existing focused Workspace hooks. */
export function WorkspaceRightPanelFiles({
  activeFilePath, entryActions: actions, fileSearch: search, fileTree, onOpenFile, rootLabel, rootPath,
  sectionCollapsed, tabIsFiles, thread, toggleSection,
}: WorkspaceRightPanelFilesProps): React.JSX.Element {
  const resourceTitles = useWorkspaceResourceTitles(thread?.id, rootPath, fileTree.tree, tabIsFiles && !sectionCollapsed);
  const titled = (node: FileNode) => {
    const title = resourceTitles.get(workspaceTreePathKey(node.path));
    return title ? { ...node, title } : node;
  };
  const searchInputRef = useRef<HTMLInputElement>(null);
  const rootMenuTarget: WorkspaceFileMenuTarget | null = rootPath
    ? { name: rootLabel, path: rootPath, kind: 'folder', isRoot: true, x: 0, y: 0 }
    : null;
  const renderFolderIcon = (name: string, expanded: boolean): ReactNode => fileTree.icons ? (
    <img src={iconUrl(folderIconName(fileTree.icons, name, expanded))} alt="" className="h-4 w-4 shrink-0" loading="lazy" decoding="async" />
  ) : <Icon icon={FolderGlyph} size="xsm" color="inherit" />;
  const renderFileIcon = (name: string, badge?: string): ReactNode => fileTree.icons ? (
    <img src={iconUrl(fileIconName(fileTree.icons, name))} alt="" className="h-4 w-4" loading="lazy" decoding="async" />
  ) : <WorkspaceFileBadge badge={badge} />;

  return (
    <>
      {tabIsFiles && <WorkspaceFileSearchControls
        rootPath={rootPath} query={search.query} searchScopePath={search.searchScopePath}
        matchCase={search.matchCase} wholeWord={search.wholeWord} useRegex={search.useRegex}
        showFilters={search.showFilters} replaceOpen={search.replaceOpen} replaceQuery={search.replaceQuery}
        includeGlobs={search.includeGlobs} excludeGlobs={search.excludeGlobs} searchInputRef={searchInputRef}
        onQueryChange={search.setQuery} onToggleMatchCase={() => search.setMatchCase((value) => !value)}
        onToggleWholeWord={() => search.setWholeWord((value) => !value)}
        onToggleUseRegex={() => search.setUseRegex((value) => !value)}
        onToggleShowFilters={() => search.setShowFilters((value) => !value)}
        onClearSearchScope={() => search.setSearchScopePath(null)}
        onToggleReplaceOpen={() => search.setReplaceOpen((value) => !value)}
        onReplaceQueryChange={search.setReplaceQuery} onIncludeGlobsChange={search.setIncludeGlobs}
        onExcludeGlobsChange={search.setExcludeGlobs}
      />}
      {actions.fileActionError && !actions.nameDialog && !actions.trashTarget && (
        <ErrorNotice title={actions.fileActionError} />
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {tabIsFiles && search.query.trim() ? (
          <WorkspaceFileSearchResults
            results={search.searchResults} loading={search.searchLoading} error={search.searchError}
            limited={search.searchLimited} activeFilePath={activeFilePath} onOpenFile={onOpenFile}
            onFileContextMenu={(event, node) => actions.openFileMenu(event, titled(node))} onFileKeyDown={(event, node) => actions.openFileMenuFromKeyboard(event, titled(node))}
            renderFileIcon={renderFileIcon}
          />
        ) : <WorkspaceFileTree
          rootPath={rootPath} rootLabel={rootLabel} tree={fileTree.tree} loading={fileTree.treeLoading}
          error={fileTree.treeError} collapsed={sectionCollapsed} activeFilePath={activeFilePath}
          hasRootMenu={!!rootMenuTarget} onToggleRoot={toggleSection}
          onRootContextMenu={(event) => { if (rootMenuTarget) actions.openFileMenu(event, rootMenuTarget); }}
          onRootKeyDown={(event) => { if (rootMenuTarget) actions.openFileMenuFromKeyboard(event, rootMenuTarget); }}
          onToggleFolder={(folder) => void fileTree.toggleFolder(folder)} onOpenFile={onOpenFile}
          onFileContextMenu={(event, node) => actions.openFileMenu(event, titled(node))} onFileKeyDown={(event, node) => actions.openFileMenuFromKeyboard(event, titled(node))}
          renderFolderIcon={renderFolderIcon} renderFileIcon={renderFileIcon} resourceTitles={resourceTitles}
        />}
      </div>
    </>
  );
}
