import { useEffect, useMemo, useState } from 'react';

import { readDirectory } from '../../../platform/tauri/files/entries.js';
import { errorMessage } from '../../../platform/tauri/operations.js';
import {
  createNameMatcher,
  createPathMatcher,
  relativePath,
  SEARCH_DEBOUNCE_MS,
  SEARCH_ENTRY_LIMIT,
  SEARCH_RESULT_LIMIT,
  type FileSearchResult,
} from './model/file-search.js';

interface UseWorkspaceFileSearchOptions {
  enabled: boolean;
  filesVersion: number;
  rootPath: string | null;
}

export interface WorkspaceFileSearch {
  excludeGlobs: string;
  includeGlobs: string;
  matchCase: boolean;
  query: string;
  replaceOpen: boolean;
  replaceQuery: string;
  searchError: string | null;
  searchLimited: boolean;
  searchLoading: boolean;
  searchResults: FileSearchResult[];
  searchScopePath: string | null;
  setExcludeGlobs: (value: string) => void;
  setIncludeGlobs: (value: string) => void;
  setMatchCase: (value: boolean | ((current: boolean) => boolean)) => void;
  setQuery: (value: string) => void;
  setReplaceOpen: (value: boolean | ((current: boolean) => boolean)) => void;
  setReplaceQuery: (value: string) => void;
  setSearchScopePath: (value: string | null) => void;
  setShowFilters: (value: boolean | ((current: boolean) => boolean)) => void;
  setUseRegex: (value: boolean | ((current: boolean) => boolean)) => void;
  setWholeWord: (value: boolean | ((current: boolean) => boolean)) => void;
  showFilters: boolean;
  useRegex: boolean;
  wholeWord: boolean;
}

/** Owns bounded, stale-safe file-name search for the active workspace root. */
export function useWorkspaceFileSearch({
  enabled,
  filesVersion,
  rootPath,
}: UseWorkspaceFileSearchOptions): WorkspaceFileSearch {
  const [query, setQuery] = useState('');
  const [searchScopePath, setSearchScopePath] = useState<string | null>(null);
  const [matchCase, setMatchCase] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [useRegex, setUseRegex] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [replaceQuery, setReplaceQuery] = useState('');
  const [includeGlobs, setIncludeGlobs] = useState('');
  const [excludeGlobs, setExcludeGlobs] = useState('');
  const [searchResults, setSearchResults] = useState<FileSearchResult[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchLimited, setSearchLimited] = useState(false);
  const pathAllowed = useMemo(
    () => createPathMatcher(includeGlobs, excludeGlobs),
    [excludeGlobs, includeGlobs],
  );

  useEffect(() => {
    setSearchScopePath(null);
  }, [filesVersion, rootPath]);

  useEffect(() => {
    let active = true;
    const trimmedQuery = query.trim();
    setSearchError(null);
    setSearchLimited(false);

    if (!enabled || !rootPath || !trimmedQuery) {
      setSearchResults([]);
      setSearchLoading(false);
      return () => { active = false; };
    }

    setSearchLoading(true);
    const timer = window.setTimeout(() => {
      const matcher = createNameMatcher(trimmedQuery, { matchCase, wholeWord, useRegex });
      if (!matcher) {
        setSearchResults([]);
        setSearchLoading(false);
        return;
      }

      void (async () => {
        const folders = [searchScopePath ?? rootPath];
        const visitedFolders = new Set<string>();
        const results: FileSearchResult[] = [];
        let inspectedEntries = 0;
        let limited = false;

        while (folders.length > 0 && active) {
          const folderPath = folders.shift();
          if (!folderPath || visitedFolders.has(folderPath)) continue;
          visitedFolders.add(folderPath);
          const entries = await readDirectory(folderPath);

          for (const entry of entries) {
            if (!active) return;
            inspectedEntries += 1;
            if (inspectedEntries > SEARCH_ENTRY_LIMIT || results.length >= SEARCH_RESULT_LIMIT) {
              limited = true;
              folders.length = 0;
              break;
            }

            if (entry.kind === 'folder') {
              folders.push(entry.path);
              continue;
            }

            const relPath = relativePath(rootPath, entry.path);
            if (!pathAllowed(relPath)) continue;
            if (!matcher(entry.name) && !matcher(relPath)) continue;
            results.push({ path: entry.path, name: entry.name, relPath, file: entry });
          }
        }

        if (!active) return;
        setSearchResults(results.sort((a, b) => a.relPath.localeCompare(b.relPath)));
        setSearchLimited(limited);
        setSearchError(null);
      })()
        .catch((error: unknown) => {
          if (active) {
            setSearchResults([]);
            setSearchError(errorMessage(error));
          }
        })
        .finally(() => {
          if (active) setSearchLoading(false);
        });
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [enabled, matchCase, pathAllowed, query, rootPath, searchScopePath, useRegex, wholeWord]);

  return {
    excludeGlobs, includeGlobs, matchCase, query, replaceOpen, replaceQuery,
    searchError, searchLimited, searchLoading, searchResults, searchScopePath,
    setExcludeGlobs, setIncludeGlobs, setMatchCase, setQuery, setReplaceOpen,
    setReplaceQuery, setSearchScopePath, setShowFilters, setUseRegex, setWholeWord,
    showFilters, useRegex, wholeWord,
  };
}
