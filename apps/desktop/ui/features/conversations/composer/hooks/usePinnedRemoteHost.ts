import { useEffect, useRef, useState } from 'react';

import {
  isRemoteHostId,
  type SshHostSummary,
} from '../../../../entities/ssh-host/public.js';
import { listSshHosts, onSshHostsChanged } from '../../../../platform/tauri/hosts.js';
import { formatOfflineHostNotice } from '../model/host-pin.js';

export interface PinnedRemoteHostState {
  host: SshHostSummary | null;
  offlineMessage: string | null;
}

/**
 * Tracks live connection state only when a composer is pinned to a remote SSH host.
 * Local chats and tests incur zero background requests or async state updates.
 */
export function usePinnedRemoteHost(hostId: string | null): PinnedRemoteHostState {
  const [state, setState] = useState<{
    forHostId: string | null;
    loaded: boolean;
    host: SshHostSummary | null;
  }>({ forHostId: null, loaded: false, host: null });
  const epochRef = useRef(0);

  useEffect(() => {
    const epoch = ++epochRef.current;
    if (!isRemoteHostId(hostId) || !hostId) {
      setState((current) =>
        current.forHostId === null && !current.loaded && current.host === null
          ? current
          : { forHostId: null, loaded: false, host: null },
      );
      return;
    }

    let active = true;
    const sync = (): void => {
      void listSshHosts()
        .then((snapshot) => {
          if (!active || epoch !== epochRef.current) return;
          const found = snapshot.hosts.find((item) => item.id === hostId) ?? null;
          setState({ forHostId: hostId, loaded: true, host: found });
        })
        .catch(() => {});
    };

    sync();
    let unlisten: (() => void) | null = null;
    void onSshHostsChanged(() => {
      if (active && epoch === epochRef.current) sync();
    })
      .then((stop) => {
        if (active && epoch === epochRef.current) unlisten = stop;
        else stop();
      })
      .catch(() => {});

    return () => {
      active = false;
      epochRef.current += 1;
      unlisten?.();
    };
  }, [hostId]);

  if (!isRemoteHostId(hostId) || !hostId || state.forHostId !== hostId) {
    return { host: null, offlineMessage: null };
  }
  const offline = state.loaded && (!state.host || state.host.state !== 'connected');
  return {
    host: state.host,
    offlineMessage: offline ? formatOfflineHostNotice(hostId, state.host) : null,
  };
}
