import { useCallback, useEffect, useMemo, useState } from 'react';
import type { HarnessInventoryItem } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import { getHarnessInventory } from '../../../../platform/tauri/harness/catalog.js';
import { resetReadyHarnesses } from '../../../agents/public.js';
import type { ManagedAgentSettings } from '../model/managed-agent-settings.js';
import { useManagedAgentConnections } from './useManagedAgentConnections.js';
import { useManagedAgentConfiguration } from './useManagedAgentConfiguration.js';
import { useManagedAgentInstall } from './useManagedAgentInstall.js';

export type { ManagedAgentSettings } from '../model/managed-agent-settings.js';

/** Inventory and composition for per-agent connection checks and configuration. */
export function useManagedAgentSettings(): ManagedAgentSettings {
  const [inventory, setInventory] = useState<HarnessInventoryItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const applyInventory = useCallback((items: HarnessInventoryItem[]): void => {
    resetReadyHarnesses();
    setInventory(current => {
      const updates = new Map(items.map(item => [item.harnessId, item]));
      const merged = current.map(item => updates.get(item.harnessId) ?? item);
      for (const item of items) {
        if (!current.some(candidate => candidate.harnessId === item.harnessId)) merged.push(item);
      }
      return merged;
    });
  }, []);

  const refresh = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      const { items } = await getHarnessInventory();
      setInventory(items);
      setSelectedId(current => current && items.some(item => item.harnessId === current) ? current : null);
      setError(null);
    } catch {
      setError('Could not load coding agents. Try again.');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  const selected = useMemo(() => inventory.find(item => item.harnessId === selectedId) ?? null,
    [inventory, selectedId]);
  const connections = useManagedAgentConnections(selected, applyInventory, setError);
  const configuration = useManagedAgentConfiguration(selected, applyInventory, setError,
    connections.beginConfigurationChange, connections.setSigningInHarness);
  const install = useManagedAgentInstall(selected, applyInventory, setError);
  const { updateEnablement } = connections;
  const waitingId = install.installingHarness;
  const selectedHarnessId = selected?.harnessId;
  // An explicit post-install check has the same live-verification gate as Enable.
  // The installation hook's passive focus refresh remains discovery-only.
  const recheckInstall = useCallback((): void => {
    if (waitingId && waitingId === selectedHarnessId) void updateEnablement(true);
  }, [selectedHarnessId, updateEnablement, waitingId]);
  const { signingInHarness } = connections;
  useEffect(() => {
    if (!signingInHarness) return undefined;
    const onFocus = (): void => {
      void getHarnessInventory(signingInHarness)
        .then(({ items }) => applyInventory(items)).catch(() => undefined);
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [applyInventory, signingInHarness]);

  const visibleInventory = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return needle === '' ? inventory : inventory.filter(item => item.displayName.toLowerCase().includes(needle));
  }, [filter, inventory]);
  const { resetEditors } = configuration;
  const selectAgent = useCallback((harnessId: string | null): void => {
    setSelectedId(harnessId);
    if (harnessId === null) return;
    resetEditors();
    setError(null);
  }, [resetEditors]);

  return {
    inventory, selected, visibleInventory, loading, error, filter,
    ...configuration, ...connections, ...install, recheckInstall,
    setFilter, refresh, selectAgent,
    dismissSignIn: () => connections.setSigningInHarness(null),
  };
}
