import { useCallback, useEffect, useRef, useState } from 'react';

import {
  LOCAL_HOST_ID,
  formatHostDisplayPath,
  isRemoteHostId,
  useSshHosts,
} from '../../../entities/ssh-host/public.js';
import { getRepositoryDefaults } from '../../../platform/tauri/projects/workspace.js';
import { getSharedHomeHostId } from '../../home/public.js';

export interface UseHostDefaultLocationOptions {
  open: boolean;
  initialHostId?: string;
  localDefault: string;
}

export interface HostDefaultLocationState {
  hostId: string;
  location: string;
  setLocation: (value: string) => void;
  remoteBrowserOpen: boolean;
  setRemoteBrowserOpen: (open: boolean) => void;
  handleHostChange: (nextHostId: string) => void;
  hostOffline: boolean;
}

export function useHostDefaultLocation({
  open,
  initialHostId,
  localDefault,
}: UseHostDefaultLocationOptions): HostDefaultLocationState {
  const { hostById } = useSshHosts();
  const [hostId, setHostId] = useState<string>(() => initialHostId ?? getSharedHomeHostId());
  const [location, setLocation] = useState<string>(() =>
    isRemoteHostId(initialHostId ?? getSharedHomeHostId()) ? '' : localDefault,
  );
  const [remoteBrowserOpen, setRemoteBrowserOpen] = useState(false);
  const epochRef = useRef(0);
  const wasOpenRef = useRef(false);

  const loadForHost = useCallback(
    (targetHostId: string, fallbackLocal: string) => {
      const epoch = ++epochRef.current;
      if (!isRemoteHostId(targetHostId)) {
        setLocation(fallbackLocal);
        return;
      }
      const known = hostById(targetHostId);
      setLocation(known?.defaultProjectsDir ? formatHostDisplayPath(known.defaultProjectsDir) : '');
      void getRepositoryDefaults(targetHostId)
        .then((defaults) => {
          if (epoch !== epochRef.current) return;
          setLocation(formatHostDisplayPath(defaults.repositoriesRoot));
        })
        .catch(() => {});
    },
    [hostById],
  );

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      wasOpenRef.current = true;
      const startHost = initialHostId ?? getSharedHomeHostId();
      setHostId(startHost);
      if (isRemoteHostId(startHost)) {
        loadForHost(startHost, localDefault);
      } else if (!location) {
        setLocation(localDefault);
      }
    } else if (open && !isRemoteHostId(hostId) && !location && localDefault) {
      setLocation(localDefault);
    } else if (!open && wasOpenRef.current) {
      wasOpenRef.current = false;
      epochRef.current += 1;
      setRemoteBrowserOpen(false);
    }
  }, [hostId, initialHostId, loadForHost, localDefault, location, open]);

  const handleHostChange = useCallback(
    (nextHostId: string): void => {
      const normalized = isRemoteHostId(nextHostId) ? nextHostId : LOCAL_HOST_ID;
      setHostId(normalized);
      setRemoteBrowserOpen(false);
      loadForHost(normalized, localDefault);
    },
    [loadForHost, localDefault],
  );

  const remoteHost = isRemoteHostId(hostId) ? hostById(hostId) : null;
  const hostOffline = isRemoteHostId(hostId) && Boolean(remoteHost && remoteHost.state !== 'connected');

  return {
    hostId,
    location,
    setLocation,
    remoteBrowserOpen,
    setRemoteBrowserOpen,
    handleHostChange,
    hostOffline,
  };
}
