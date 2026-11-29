import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';

import type { Workspace } from '../../../entities/workspace/model/workspace.js';
import { invokeFinite } from '../../../platform/tauri/client.js';
import { listSshHosts, onSshHostsChanged } from '../../../platform/tauri/hosts.js';
import { isBrowserPreview } from '../../../platform/tauri/runtime.js';

function reconcileRows<Row extends { id: string }>(before: Row[], current: Row[], incoming: Row[]): Row[] {
  if (before === current) return incoming;
  const beforeById = new Map(before.map(row => [row.id, row] as const));
  const currentById = new Map(current.map(row => [row.id, row] as const));
  const changed = new Map(current.filter(row => beforeById.get(row.id) !== row).map(row => [row.id, row] as const));
  const refreshed: Row[] = [];
  for (const row of incoming) {
    if (beforeById.has(row.id) && !currentById.has(row.id)) continue;
    refreshed.push(changed.get(row.id) ?? row);
    changed.delete(row.id);
  }
  return [...changed.values(), ...refreshed];
}

/**
 * Tracks whether SSH hosts are configured and refreshes the workspace snapshot
 * whenever SSH hosts connect, disconnect, or are removed.
 */
export function useSshWorkspaceSync({
  userId,
  workspace,
  setWorkspace,
}: {
  userId: string | null;
  workspace: Workspace;
  setWorkspace: Dispatch<SetStateAction<Workspace>>;
}): { hasConfiguredSshHosts: boolean } {
  const [configured, setConfigured] = useState<{ userId: string; hasHosts: boolean } | null>(null);
  const accountEpoch = useRef(0);
  const latest = useRef({ userId, workspace, setWorkspace });
  latest.current = { userId, workspace, setWorkspace };

  useEffect(() => {
    if (!userId || isBrowserPreview) return;
    const epoch = ++accountEpoch.current;
    const ownsAccount = (): boolean => epoch === accountEpoch.current && latest.current.userId === userId;
    let hostsSequence = 0;
    let workspaceSequence = 0;

    const syncHostsCount = (): void => {
      const request = ++hostsSequence;
      void listSshHosts()
        .then((snapshot) => {
          if (ownsAccount() && request === hostsSequence) {
            setConfigured({ userId, hasHosts: snapshot.hosts.length > 0 });
          }
        })
        .catch(() => {});
    };

    const reloadWorkspace = (): void => {
      syncHostsCount();
      const request = ++workspaceSequence;
      const before = latest.current.workspace;
      const ownsRequest = (): boolean => ownsAccount() && request === workspaceSequence;
      void invokeFinite<Workspace>('load_workspace')
        .then((snapshot) => {
          if (!ownsRequest() || !snapshot) return;
          latest.current.setWorkspace(current => {
            if (!ownsRequest()) return current;
            if (current === before) return snapshot;
            // Keep changes the Console made while the native read was outstanding.
            return {
              ...snapshot,
              repositories: reconcileRows(before.repositories, current.repositories, snapshot.repositories),
              threads: reconcileRows(before.threads, current.threads, snapshot.threads),
            };
          });
        })
        .catch(() => {});
    };

    syncHostsCount();
    let unlisten: (() => void) | null = null;
    void onSshHostsChanged(() => {
      if (ownsAccount()) reloadWorkspace();
    })
      .then((stop) => {
        if (ownsAccount()) unlisten = stop;
        else stop();
      })
      .catch(() => {});

    return () => {
      accountEpoch.current += 1;
      unlisten?.();
    };
  }, [userId]);

  return { hasConfiguredSshHosts: configured?.userId === userId && configured.hasHosts };
}
