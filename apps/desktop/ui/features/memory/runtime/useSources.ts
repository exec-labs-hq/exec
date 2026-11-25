import { useCallback, useEffect, useState } from 'react';
import { showErrorToast } from '../../../components/toast.js';
import {
  configureSource,
  configureSourceMcp,
  deleteSourceData,
  listSources,
  refreshSource as refreshSourceIpc,
  startImport,
  startSync,
} from '../api/client.js';
import type { ContentLevel, SourceDescriptor, SourceMcpConfigResult } from '../model/types.js';

const MANAGED_AGENTS: Readonly<Record<string, true>> = {
  claude_code: true,
  codex: true,
  pi: true,
  opencode: true,
  copilot: true,
  kimi_code: true,
  grok_build: true,
  antigravity: true,
  antigravity_cli: true,
  cursor: true,
  muse_code: true,
  hermes: true,
  omp: true,
};

export interface UseSourcesResult {
  sources: SourceDescriptor[];
  managedAgents: SourceDescriptor[];
  terminalAgents: SourceDescriptor[];
  enabledCount: number;
  totalStorageBytes: number;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  syncAll: () => Promise<void>;
  syncSource: (sourceId: string) => Promise<void>;
  toggleSource: (sourceId: string, enabled: boolean) => Promise<void>;
  setContentLevel: (sourceId: string, level: ContentLevel) => Promise<void>;
  triggerRefresh: (sourceId: string) => Promise<void>;
  purgeSource: (sourceId: string) => Promise<void>;
  setupMcp: (sourceId: string) => Promise<SourceMcpConfigResult>;
  startImportSession: (sourceId: string) => Promise<void>;
}

export function useSources(): UseSourcesResult {
  const [sources, setSources] = useState<SourceDescriptor[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const list = await listSources();
      setSources(Array.isArray(list) ? list : ((list as unknown as { sources?: SourceDescriptor[] })?.sources ?? []));
    } catch {
      setError('Memory sources are unavailable right now. Try again.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const syncAll = useCallback(async () => {
    try {
      setError(null);
      await startSync();
      await refresh();
    } catch {
      setError("Couldn't sync memory sources. Try again.");
    }
  }, [refresh]);

  const syncSource = useCallback(
    async (sourceId: string) => {
      try {
        setError(null);
        await startSync(sourceId);
        await refresh();
      } catch (err) {
        setError("Couldn't sync memory source. Try again.");
        throw err;
      }
    },
    [refresh],
  );

  const toggleSource = useCallback(async (sourceId: string, enabled: boolean) => {
    try {
      setError(null);
      const updated = await configureSource({ source_id: sourceId, enabled });
      setSources((curr) => curr.map((s) => (s.id === sourceId ? updated : s)));
    } catch (err) {
      setError("Couldn't update session collection. Try again.");
      throw err;
    }
  }, []);

  const setContentLevel = useCallback(
    async (sourceId: string, content_level: ContentLevel) => {
      try {
        setError(null);
        const updated = await configureSource({ source_id: sourceId, content_level });
        setSources((curr) => curr.map((s) => (s.id === sourceId ? updated : s)));
      } catch (err) {
        setError("Couldn't update content capture level. Try again.");
        throw err;
      }
    },
    [],
  );

  const triggerRefresh = useCallback(async (sourceId: string) => {
    try {
      setError(null);
      const updated = await refreshSourceIpc(sourceId);
      setSources((curr) => curr.map((s) => (s.id === sourceId ? updated : s)));
    } catch {
      const message = "Couldn't refresh memory source. Try again.";
      setError(message);
      showErrorToast(message, `memory:refresh:${sourceId}`);
    }
  }, []);

  const purgeSource = useCallback(
    async (sourceId: string) => {
      try {
        setError(null);
        await deleteSourceData(sourceId);
        await refresh();
      } catch (err) {
        setError("Couldn't remove imported session data. Try again.");
        throw err;
      }
    },
    [refresh],
  );

  const setupMcp = useCallback(
    async (sourceId: string): Promise<SourceMcpConfigResult> => {
      const res = await configureSourceMcp(sourceId);
      await refresh();
      return res;
    },
    [refresh],
  );

  const startImportSession = useCallback(
    async (sourceId: string) => {
      try {
        setError(null);
        await startImport(sourceId);
        await refresh();
      } catch {
        const message = "Couldn't start history import. Try again.";
        setError(message);
        showErrorToast(message, `memory:import:${sourceId}`);
      }
    },
    [refresh],
  );

  const managedAgents = sources.filter((s) => Boolean(MANAGED_AGENTS[s.harness_id]));
  const terminalAgents = sources.filter((s) => !MANAGED_AGENTS[s.harness_id]);
  const enabledCount = sources.filter((s) => s.enabled).length;
  const totalStorageBytes = sources.reduce((acc, s) => acc + (s.stored_bytes ?? 0), 0);

  return {
    sources,
    managedAgents,
    terminalAgents,
    enabledCount,
    totalStorageBytes,
    loading,
    error,
    refresh,
    syncAll,
    syncSource,
    toggleSource,
    setContentLevel,
    triggerRefresh,
    purgeSource,
    setupMcp,
    startImportSession,
  };
}
