import type { JSX, KeyboardEvent, MouseEvent, ReactNode } from 'react';

import type { WorkspaceFileTreeNode } from '../model/file-tree.js';
import { SEARCH_RESULT_LIMIT, type FileSearchResult } from '../model/file-search.js';
import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { LoadingIndicator } from '../../../../components/LoadingIndicator.js';

export interface WorkspaceFileSearchResultsProps {
  results: readonly FileSearchResult[];
  loading: boolean;
  error: string | null;
  limited: boolean;
  activeFilePath?: string;
  onOpenFile: (file: WorkspaceFileTreeNode) => void;
  onFileContextMenu: (event: MouseEvent<HTMLButtonElement>, file: WorkspaceFileTreeNode) => void;
  onFileKeyDown: (event: KeyboardEvent<HTMLButtonElement>, file: WorkspaceFileTreeNode) => void;
  renderFileIcon: (name: string, badge?: string) => ReactNode;
}

/** Presents filtered results while the search hook keeps its stale-result fences. */
export function WorkspaceFileSearchResults({
  results,
  loading,
  error,
  limited,
  activeFilePath,
  onOpenFile,
  onFileContextMenu,
  onFileKeyDown,
  renderFileIcon,
}: WorkspaceFileSearchResultsProps): JSX.Element {
  return (
    <div className="flex flex-col">
      {loading && results.length === 0 ? (
        <LoadingIndicator label="Searching files" className="px-2 py-2 text-[13px] text-muted-foreground" />
      ) : error ? (
        <>
          <ErrorNotice title={error} />
          <p className="px-2 py-2 text-[13px] text-muted-foreground">Search unavailable.</p>
        </>
      ) : results.length === 0 ? (
        <p className="px-2 py-2 text-[13px] text-muted-foreground">No files match your search.</p>
      ) : (
        <>
          {limited && (
            <p className="px-2 py-1.5 text-[12px] text-muted-foreground">Showing first {SEARCH_RESULT_LIMIT} matching files.</p>
          )}
          {results.map((result) => (
            <button
              type="button"
              key={result.path}
              title={result.relPath}
              onClick={() => onOpenFile(result.file)}
              onContextMenu={(event) => onFileContextMenu(event, result.file)}
              onKeyDown={(event) => onFileKeyDown(event, result.file)}
              className={'flex w-full items-center gap-2.5 rounded-sm px-2 py-1.5 text-left text-[13px] text-foreground ' +
                (activeFilePath === result.path ? 'bg-accent' : 'interactive-surface')}
            >
              <span className="flex w-4 shrink-0 justify-center">{renderFileIcon(result.name, result.file.badge)}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate">{result.name}</span>
                <span className="block truncate text-[11px] text-muted-foreground">{result.relPath}</span>
              </span>
            </button>
          ))}
        </>
      )}
    </div>
  );
}
