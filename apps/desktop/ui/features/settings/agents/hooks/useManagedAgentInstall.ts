import { useCallback, useEffect } from 'react';
import type { HarnessInventoryItem } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import { getHarnessInventory } from '../../../../platform/tauri/harness/catalog.js';
import { useAgentInstall } from './useAgentInstall.js';
export function useManagedAgentInstall(
  selected: HarnessInventoryItem | null,
  applyInventory: (items: HarnessInventoryItem[]) => void,
  setError: (error: string | null) => void,
) {
  const refreshInstalled = useCallback(async (harnessId: string, signal: AbortSignal): Promise<boolean> => {
    const { items } = await getHarnessInventory(harnessId);
    if (signal.aborted) return false;
    applyInventory(items);
    return items.some(item => item.harnessId === harnessId && item.detected);
  }, [applyInventory]);
  const install = useAgentInstall(selected ? {
    id: selected.harnessId, installationUrl: selected.installationUrl,
  } : null, refreshInstalled, setError);
  const { installingHarness, dismissInstall } = install;
  useEffect(() => {
    if (selected?.detected && installingHarness === selected.harnessId) dismissInstall();
  }, [dismissInstall, installingHarness, selected?.detected, selected?.harnessId]);
  return install;
}
