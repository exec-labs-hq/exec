import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { getLocalHostname } from '../../../platform/tauri/app.js';
import { on } from '../../../platform/tauri/events.js';
import {
  LOCAL_HOST_ID,
  listSshHosts,
  onSshHostsChanged,
  type SshHostSummary,
} from '../../../platform/tauri/hosts.js';
import type { HostOption } from '../model/types.js';

export interface UseSshHostsResult {
  localHostname: string;
  hosts: readonly SshHostSummary[];
  options: readonly HostOption[];
  revision: number;
  loading: boolean;
  catalogStatus: 'loading' | 'ready' | 'unavailable';
  refresh: () => Promise<void>;
  hostById: (hostId: string | null | undefined) => SshHostSummary | null;
}

export function useSshHosts(): UseSshHostsResult {
  const [localHostname, setLocalHostname] = useState('Mac');
  const [hosts, setHosts] = useState<readonly SshHostSummary[]>([]);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [catalogStatus, setCatalogStatus] = useState<UseSshHostsResult['catalogStatus']>('loading');
  const epochRef = useRef(0);

  const refresh = useCallback(async () => {
    const epoch = ++epochRef.current;
    setCatalogStatus('loading');
    try {
      const snapshot = await listSshHosts();
      if (epoch !== epochRef.current) return;
      setHosts(snapshot.hosts);
      setRevision(snapshot.revision);
      setCatalogStatus('ready');
    } catch {
      if (epoch !== epochRef.current) return;
      setCatalogStatus('unavailable');
    } finally {
      if (epoch === epochRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void getLocalHostname()
      .then((name) => {
        if (active && name?.trim()) setLocalHostname(name.trim());
      })
      .catch(() => {});
    void refresh();

    const refreshOnline = () => { void refresh(); };
    window.addEventListener('online', refreshOnline);
    const cleanups: Array<() => void> = [() => window.removeEventListener('online', refreshOnline)];
    void onSshHostsChanged(() => {
      if (active) void refresh();
    }).then((unlisten) => {
      if (active) cleanups.push(unlisten);
      else unlisten();
    });
    void on('auth:session-changed', () => {
      if (!active) return;
      setHosts([]);
      setRevision(0);
      void refresh();
    }).then((unlisten) => {
      if (active) cleanups.push(unlisten);
      else unlisten();
    });

    return () => {
      active = false;
      epochRef.current += 1;
      for (const fn of cleanups) fn();
    };
  }, [refresh]);

  const options = useMemo<readonly HostOption[]>(() => {
    const localOption: HostOption = {
      id: LOCAL_HOST_ID,
      label: 'This Mac',
      detail: localHostname,
      connected: true,
      isLocal: true,
      state: 'connected',
    };
    const remoteOptions: HostOption[] = hosts.map((host) => ({
      id: host.id,
      label: host.label || `${host.username}@${host.hostname}`,
      detail: `${host.username}@${host.hostname}${host.port !== 22 ? `:${host.port}` : ''}`,
      connected: host.state === 'connected',
      isLocal: false,
      state: host.state,
      host,
    }));
    return [localOption, ...remoteOptions];
  }, [hosts, localHostname]);

  const hostById = useCallback(
    (hostId: string | null | undefined): SshHostSummary | null => {
      if (!hostId || hostId === LOCAL_HOST_ID) return null;
      return hosts.find((item) => item.id === hostId) ?? null;
    },
    [hosts],
  );

  return { localHostname, hosts, options, revision, loading, catalogStatus, refresh, hostById };
}
