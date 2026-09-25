import { useCallback, useEffect, useRef, useState } from 'react';

import { browserClearData, browserImport, browserImportSources } from '../../../platform/tauri/browser.js';
import type { ImportBrowser, ImportResult, ImportSelection } from './model/import-types.js';

/** The first profile of the first available browser, or null if none. */
function defaultProfilePath(sources: ImportBrowser[]): string | null {
  const available = sources.find((browser) => browser.available && browser.profiles.length > 0);
  return available?.profiles[0]?.path ?? null;
}

export interface UseBrowserSettingsOptions {
  autoOpenImport?: boolean;
}

/**
 * Owns the Browser settings reads and mutations: discovering importable
 * browsers, importing from one, and clearing the built-in browser's data.
 *
 * Import and clear both act on the built-in browser's own store. Native creates
 * a short-lived store handle when no visible tab exists, so Settings works
 * before someone has opened the browser for the first time.
 */
export function useBrowserSettings(options?: UseBrowserSettingsOptions) {
  const autoOpenImport = options?.autoOpenImport ?? false;
  const [importOpen, setImportOpen] = useState(false);
  const [sources, setSources] = useState<ImportBrowser[]>([]);
  const [loadingSources, setLoadingSources] = useState(false);
  const [sourcesError, setSourcesError] = useState<string | null>(null);
  const [selectedProfilePath, setSelectedProfilePath] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);

  const [clearPending, setClearPending] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);
  const [clearedAt, setClearedAt] = useState<number | null>(null);

  const autoOpenedRef = useRef(false);

  const openImport = useCallback((): void => {
    setImportOpen(true);
    setImportError(null);
    setImportResult(null);
    setLoadingSources(true);
    void browserImportSources()
      .then((next) => {
        setSources(next);
        setSelectedProfilePath((current) => current ?? defaultProfilePath(next));
        setSourcesError(null);
      })
      .catch(() => setSourcesError('Exec could not read your installed browsers. Try again.'))
      .finally(() => setLoadingSources(false));
  }, []);

  useEffect(() => {
    if (autoOpenImport && !autoOpenedRef.current) {
      autoOpenedRef.current = true;
      openImport();
    } else if (!autoOpenImport) {
      autoOpenedRef.current = false;
    }
  }, [autoOpenImport, openImport]);

  const closeImport = useCallback((): void => {
    if (importing) return;
    setImportOpen(false);
  }, [importing]);

  const runImport = useCallback((selection: ImportSelection): void => {
    if (!selectedProfilePath) return;
    setImporting(true);
    setImportError(null);
    void browserImport({ profilePath: selectedProfilePath, ...selection })
      .then((result) => {
        setImportResult(result);
        setImportOpen(false);
      })
      .catch((error: unknown) => {
        setImportError(error instanceof Error ? error.message : 'Import did not finish. Try again.');
      })
      .finally(() => setImporting(false));
  }, [selectedProfilePath]);

  const confirmClear = useCallback((): void => {
    setClearing(true);
    setClearError(null);
    void browserClearData()
      .then(() => {
        setClearedAt(Date.now());
        setClearPending(false);
      })
      .catch((error: unknown) => {
        setClearError(error instanceof Error ? error.message : 'Could not clear browsing data. Try again.');
      })
      .finally(() => setClearing(false));
  }, []);

  return {
    importOpen,
    openImport,
    closeImport,
    sources,
    loadingSources,
    sourcesError,
    selectedProfilePath,
    selectProfile: setSelectedProfilePath,
    importing,
    importError,
    importResult,
    runImport,
    clearPending,
    requestClear: () => { setClearError(null); setClearPending(true); },
    cancelClear: () => setClearPending(false),
    clearing,
    clearError,
    clearedAt,
    confirmClear,
  };
}
