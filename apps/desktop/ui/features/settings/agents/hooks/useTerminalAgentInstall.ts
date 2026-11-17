import { useCallback } from 'react';
import { getTerminalAgentCatalog, type TerminalAgentCatalogItem } from '../../../../platform/tauri/terminal/catalog.js';
import { revalidateTerminalAgents } from '../../../terminal/public.js';
import { useAgentInstall } from './useAgentInstall.js';

export function useTerminalAgentInstall(
  agent: TerminalAgentCatalogItem,
  onChanged: () => void,
  setError: (error: string | null) => void,
) {
  const refreshInstalled = useCallback(async (id: string, signal: AbortSignal): Promise<boolean> => {
    const { items } = await getTerminalAgentCatalog();
    if (signal.aborted) return false;
    revalidateTerminalAgents();
    onChanged();
    return items.some(item => item.id === id && item.terminal.found);
  }, [onChanged]);
  return useAgentInstall({ id: agent.id, installationUrl: agent.installationUrl }, refreshInstalled, setError);
}
