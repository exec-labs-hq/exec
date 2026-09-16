import { useCallback, useEffect, useMemo, useState } from 'react';

import type { HarnessInventoryItem } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import { getHarnessInventory } from '../../../../platform/tauri/harness/catalog.js';
import {
  openHarnessConfiguration,
  setHarnessApiKey,
  setHarnessEnabled,
  setHarnessExecutablePath,
  startHarnessSignIn,
} from '../../../../platform/tauri/harness/configuration.js';
import { resetReadyHarnesses } from '../../../agents/public.js';

export interface ManagedAgentSettings {
  inventory: HarnessInventoryItem[];
  selected: HarnessInventoryItem | null;
  visibleInventory: HarnessInventoryItem[];
  loading: boolean;
  error: string | null;
  filter: string;
  editingExecutable: string | null;
  executablePath: string;
  editingApiKey: string | null;
  apiKey: string;
  savingTarget: string | null;
  savingEnablement: boolean;
  refresh: () => Promise<void>;
  selectAgent: (harnessId: string | null) => void;
  setFilter: (filter: string) => void;
  setExecutablePath: (path: string) => void;
  setApiKey: (key: string) => void;
  toggleExecutable: (targetId: string) => void;
  toggleApiKey: (targetId: string) => void;
  updateEnablement: (enabled: boolean) => Promise<void>;
  openConfiguration: (targetId: string) => Promise<void>;
  saveExecutable: (targetId: string, useSystemPath?: boolean) => Promise<void>;
  saveApiKey: (targetId: string, remove?: boolean) => Promise<void>;
  startSignIn: (targetId: string) => Promise<void>;
}

/** Catalog state and mutations for managed coding-agent Settings. */
export function useManagedAgentSettings(): ManagedAgentSettings {
  const [inventory, setInventory] = useState<HarnessInventoryItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editingExecutable, setEditingExecutable] = useState<string | null>(null);
  const [executablePath, setExecutablePath] = useState('');
  const [editingApiKey, setEditingApiKey] = useState<string | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [savingTarget, setSavingTarget] = useState<string | null>(null);
  const [savingEnablement, setSavingEnablement] = useState(false);
  const [filter, setFilter] = useState('');

  const refresh = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      const { items } = await getHarnessInventory();
      setInventory(items);
      setSelectedId((current) => (current && items.some((item) => item.harnessId === current) ? current : null));
      setError(null);
    } catch {
      setError('Could not refresh coding agents. Try again.');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  const selected = useMemo(
    () => inventory.find((item) => item.harnessId === selectedId) ?? null,
    [inventory, selectedId],
  );
  const visibleInventory = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return needle === '' ? inventory : inventory.filter((item) => item.displayName.toLowerCase().includes(needle));
  }, [filter, inventory]);
  const applyInventory = useCallback((items: HarnessInventoryItem[]): void => {
    resetReadyHarnesses();
    setInventory((current) => {
      const updates = new Map(items.map((item) => [item.harnessId, item]));
      const merged = current.map((item) => updates.get(item.harnessId) ?? item);
      for (const item of items) {
        if (!current.some((candidate) => candidate.harnessId === item.harnessId)) merged.push(item);
      }
      return merged;
    });
  }, []);
  const updateEnablement = useCallback(async (enabled: boolean): Promise<void> => {
    if (!selected) return;
    setSavingEnablement(true);
    try {
      applyInventory((await setHarnessEnabled(selected.harnessId, enabled)).items);
      setError(null);
    } catch {
      setError(enabled ? 'Finish setting up this coding agent, then try enabling it again.' : 'Could not disable this coding agent. Try again.');
    } finally {
      setSavingEnablement(false);
    }
  }, [applyInventory, selected]);
  const openConfiguration = useCallback(async (targetId: string): Promise<void> => {
    if (!selected) return;
    setSavingTarget(targetId);
    try {
      await openHarnessConfiguration(selected.harnessId, targetId);
      setError(null);
    } catch {
      setError('Could not open this agent configuration. Try again.');
    } finally {
      setSavingTarget(null);
    }
  }, [selected]);
  const saveExecutable = useCallback(async (targetId: string, useSystemPath = false): Promise<void> => {
    if (!selected) return;
    const trimmedPath = executablePath.trim();
    if (!useSystemPath && !trimmedPath) {
      setError('Enter the absolute path to the agent executable.');
      return;
    }
    setSavingTarget(targetId);
    try {
      applyInventory((await setHarnessExecutablePath(selected.harnessId, targetId, useSystemPath ? null : trimmedPath)).items);
      setEditingExecutable(null);
      setExecutablePath('');
      setError(null);
    } catch {
      setError('Could not update this agent executable. Check the path and try again.');
    } finally {
      setSavingTarget(null);
    }
  }, [applyInventory, executablePath, selected]);
  const saveApiKey = useCallback(async (targetId: string, remove = false): Promise<void> => {
    if (!selected) return;
    if (!remove && !apiKey.trim()) {
      setError('Enter an API key.');
      return;
    }
    setSavingTarget(targetId);
    try {
      applyInventory((await setHarnessApiKey(selected.harnessId, targetId, remove ? null : apiKey.trim())).items);
      setEditingApiKey(null);
      setApiKey('');
      setError(null);
    } catch {
      setError('Could not update this agent API key. Try again.');
    } finally {
      setSavingTarget(null);
    }
  }, [apiKey, applyInventory, selected]);
  const startSignIn = useCallback(async (targetId: string): Promise<void> => {
    if (!selected) return;
    setSavingTarget(targetId);
    try {
      await startHarnessSignIn(selected.harnessId, targetId);
      setError(null);
    } catch {
      setError('Could not start this agent sign-in. Try again.');
    } finally {
      setSavingTarget(null);
    }
  }, [selected]);
  const selectAgent = useCallback((harnessId: string | null): void => {
    setSelectedId(harnessId);
    if (harnessId === null) return;
    setEditingExecutable(null);
    setEditingApiKey(null);
    setExecutablePath('');
    setApiKey('');
    setError(null);
  }, []);
  const toggleExecutable = useCallback((targetId: string): void => {
    setEditingExecutable((current) => current === targetId ? null : targetId);
    setExecutablePath('');
  }, []);
  const toggleApiKey = useCallback((targetId: string): void => {
    setEditingApiKey((current) => current === targetId ? null : targetId);
    setApiKey('');
  }, []);
  return {
    inventory, selected, visibleInventory, loading, error, filter, editingExecutable, executablePath,
    editingApiKey, apiKey, savingTarget, savingEnablement, refresh, selectAgent, setFilter,
    setExecutablePath, setApiKey, toggleExecutable, toggleApiKey, updateEnablement,
    openConfiguration, saveExecutable, saveApiKey, startSignIn,
  };
}
