import { useCallback, useEffect, useRef, useState } from 'react';
import { loadWorkspace } from '../../../../platform/tauri/projects/workspace.js';
import { createMcpClient, listMcpClients, revokeMcpClient, type McpClientApproval, type McpClientConnection } from '../../../../platform/tauri/mcp-clients.js';
import type { Workspace } from '../../../../entities/workspace/model/workspace.js';

/** No secret enters renderer state. A failed refresh retains the last authoritative snapshot. */
export function useMcpClients() {
  const [connections, setConnections] = useState<McpClientConnection[]>([]);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  const pending = useRef(false);
  const refresh = useCallback(async (): Promise<void> => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      const [nextConnections, nextWorkspace] = await Promise.all([listMcpClients(), loadWorkspace()]);
      if (alive.current) { setConnections(nextConnections); setWorkspace(nextWorkspace); setError(null); }
    } catch {
      if (alive.current) setError('Connections could not be loaded. Make sure Exec is signed in, then try again.');
    } finally {
      pending.current = false;
      if (alive.current) setBusy(false);
    }
  }, []);
  useEffect(() => {
    alive.current = true;
    void refresh();
    return () => { alive.current = false; };
  }, [refresh]);
  const mutate = useCallback(async (operation: () => Promise<unknown>): Promise<boolean> => {
    if (pending.current) return false;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      await operation();
      try {
        const next = await listMcpClients();
        if (alive.current) setConnections(next);
      } catch {
        if (alive.current) setError('Connection saved. Refresh to load its latest activity.');
      }
      return true;
    } catch {
      if (alive.current) setError('The connection could not be updated. Check your sign-in and system credential store, then try again.');
      return false;
    } finally {
      pending.current = false;
      if (alive.current) setBusy(false);
    }
  }, []);
  return { connections, workspace, busy, error, refresh,
    approve: (approval: McpClientApproval) => mutate(async () => {
      const created = await createMcpClient(approval);
      if (alive.current) setConnections((current) => [...current.filter((item) => item.connectionId !== created.connectionId), created]);
    }),
    revoke: (connectionId: string) => mutate(async () => {
      await revokeMcpClient(connectionId);
      if (alive.current) setConnections((current) => current.map((item) => item.connectionId === connectionId
        ? { ...item, status: 'revoked', activeSessions: 0 } : item));
    }),
  };
}
