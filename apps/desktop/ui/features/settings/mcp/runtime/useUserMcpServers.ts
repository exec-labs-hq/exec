import { useCallback, useEffect, useRef, useState } from 'react';
import { LOCAL_HOST_ID, isRemoteHostId } from '../../../../entities/ssh-host/public.js';
import { isServiceError } from '../../../../platform/tauri/client.js';
import {
  listUserMcpServers,
  removeUserMcpServer,
  resetUserMcpServers,
  saveUserMcpServer,
  type UserMcpServerInput,
  type UserMcpServersSnapshot,
} from '../../../../platform/tauri/user-mcp-servers.js';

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

export function useUserMcpServers(hostId: string = LOCAL_HOST_ID, hostOnline = true) {
  const [snapshot, setSnapshot] = useState<UserMcpServersSnapshot>({ revision: 0, servers: [] });
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [corrupt, setCorrupt] = useState(false);
  const epochRef = useRef(0);
  const pendingEpochRef = useRef<number | null>(null);
  const remote = isRemoteHostId(hostId);

  const perform = useCallback(async (operation: () => Promise<UserMcpServersSnapshot>): Promise<boolean> => {
    if (pendingEpochRef.current === epochRef.current) return false;
    const epoch = epochRef.current;
    pendingEpochRef.current = epoch;
    setBusy(true);
    setError(null);
    try {
      const next = await operation();
      if (epoch === epochRef.current) {
        setSnapshot(next);
        setLoaded(true);
        setCorrupt(false);
      }
      return epoch === epochRef.current;
    } catch (failure) {
      if (epoch === epochRef.current) {
        setError(errorMessage(failure));
        setCorrupt(isServiceError(failure) && failure.code === 'mcp_settings_corrupt');
      }
      return false;
    } finally {
      if (pendingEpochRef.current === epoch) pendingEpochRef.current = null;
      if (epoch === epochRef.current) setBusy(false);
    }
  }, []);

  const refresh = useCallback(
    () => perform(() => (remote ? listUserMcpServers(hostId) : listUserMcpServers())),
    [hostId, perform, remote],
  );

  useEffect(() => {
    epochRef.current += 1;
    pendingEpochRef.current = null;
    setSnapshot({ revision: 0, servers: [] });
    setLoaded(false);
    setError(null);
    setCorrupt(false);
    if (remote && !hostOnline) {
      setBusy(false);
      return () => { epochRef.current += 1; };
    }
    void refresh();
    return () => {
      epochRef.current += 1;
      pendingEpochRef.current = null;
    };
  }, [hostId, hostOnline, refresh, remote]);

  return {
    ...snapshot,
    loaded,
    busy,
    error,
    corrupt,
    refresh,
    reset: () => perform(() => (remote ? resetUserMcpServers(hostId) : resetUserMcpServers())),
    save: (server: UserMcpServerInput) =>
      perform(() => (remote ? saveUserMcpServer(snapshot.revision, server, hostId) : saveUserMcpServer(snapshot.revision, server))),
    remove: (id: string) =>
      perform(() => (remote ? removeUserMcpServer(snapshot.revision, id, hostId) : removeUserMcpServer(snapshot.revision, id))),
  };
}
