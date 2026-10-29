import { useCallback, useEffect, useRef, useState } from 'react';
import { isServiceError } from '../../../../platform/tauri/client.js';
import { listUserMcpServers, removeUserMcpServer, resetUserMcpServers, saveUserMcpServer, type UserMcpServerInput, type UserMcpServersSnapshot } from '../../../../platform/tauri/user-mcp-servers.js';

function errorMessage(failure: unknown): string {
  switch (isServiceError(failure) ? failure.code : undefined) {
    case 'user_mcp_conflict': return 'These servers changed in another window. Refresh before saving again.';
    case 'invalid_mcp_settings': return 'Check the server name, address, arguments and credential format.';
    case 'not_allowed': return 'Sign in to manage your tool servers.';
    case 'mcp_settings_corrupt': return 'Your saved tool settings are damaged and cannot be read. Reset them to continue.';
    case 'mcp_settings_unavailable': return 'Your saved tool settings could not be opened securely. Unlock your device and try again.';
    default: return 'Server settings could not be loaded or saved. Try again.';
  }
}

export function useUserMcpServers() {
  const [snapshot, setSnapshot] = useState<UserMcpServersSnapshot>({ revision: 0, servers: [] });
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [corrupt, setCorrupt] = useState(false);
  const alive = useRef(true);
  const pending = useRef(false);
  const perform = useCallback(async (operation: () => Promise<UserMcpServersSnapshot>): Promise<boolean> => {
    if (pending.current) return false;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      const next = await operation();
      if (alive.current) { setSnapshot(next); setLoaded(true); setCorrupt(false); }
      return true;
    } catch (failure) {
      if (alive.current) { setError(errorMessage(failure)); setCorrupt(isServiceError(failure) && failure.code === 'mcp_settings_corrupt'); }
      return false;
    } finally {
      pending.current = false;
      if (alive.current) setBusy(false);
    }
  }, []);
  const refresh = useCallback(() => perform(listUserMcpServers), [perform]);
  useEffect(() => {
    alive.current = true;
    void refresh();
    return () => { alive.current = false; };
  }, [refresh]);
  return { ...snapshot, loaded, busy, error, corrupt, refresh,
    reset: () => perform(resetUserMcpServers),
    save: (server: UserMcpServerInput) => perform(() => saveUserMcpServer(snapshot.revision, server)),
    remove: (id: string) => perform(() => removeUserMcpServer(snapshot.revision, id)),
  };
}
