import { useCallback, useEffect, useRef, useState } from 'react';

import { isOssMode } from './oss-mode.js';
import {
  onOssProvidersChanged,
  ossProvidersGet,
  ossProvidersSave,
  type OssProvidersPatch,
  type OssProvidersStatus,
} from './oss-providers.js';

export interface UseOssProvidersResult {
  status: OssProvidersStatus | null;
  loading: boolean;
  saving: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  save: (patch: OssProvidersPatch) => Promise<OssProvidersStatus | null>;
}

/**
 * Subscribes to OSS provider status (`oss_providers_get` + `oss:providers_changed`) with
 * mount/epoch guards. In Commercial mode (`!isOssMode()`), performs zero IPC calls.
 */
export function useOssProviders(): UseOssProvidersResult {
  const oss = isOssMode();
  const [status, setStatus] = useState<OssProvidersStatus | null>(null);
  const [loading, setLoading] = useState<boolean>(oss);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const epochRef = useRef(0);

  const refresh = useCallback(async (): Promise<void> => {
    if (!isOssMode()) return;
    const epoch = ++epochRef.current;
    if (mountedRef.current) setLoading(true);
    try {
      const next = await ossProvidersGet();
      if (!mountedRef.current || epoch !== epochRef.current) return;
      setStatus(next);
      setError(null);
    } catch {
      if (!mountedRef.current || epoch !== epochRef.current) return;
      setError("Couldn't load provider keys right now. Try again.");
    } finally {
      if (mountedRef.current && epoch === epochRef.current) {
        setLoading(false);
      }
    }
  }, []);

  const save = useCallback(async (patch: OssProvidersPatch): Promise<OssProvidersStatus | null> => {
    if (!isOssMode()) return null;
    const epoch = ++epochRef.current;
    if (mountedRef.current) {
      setSaving(true);
      setError(null);
    }
    try {
      const updated = await ossProvidersSave(patch);
      if (mountedRef.current) {
        epochRef.current = Math.max(epochRef.current, epoch);
        setStatus(updated);
        setError(null);
      }
      return updated;
    } catch (reason: unknown) {
      if (mountedRef.current) {
        const invalidKey = typeof reason === 'object' && reason !== null && 'code' in reason && reason.code === 'invalid_api_key';
        setError(invalidKey
          ? 'Enter a valid API key without line breaks (up to 512 characters).'
          : "Couldn't save provider keys right now. Try again.");
      }
      return null;
    } finally {
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    if (!oss) {
      setStatus(null);
      setLoading(false);
      setError(null);
      return () => {
        mountedRef.current = false;
      };
    }
    let active = true;
    const offPromise = onOssProvidersChanged((next) => {
      if (!active || !mountedRef.current) return;
      epochRef.current += 1;
      setStatus(next);
      setError(null);
      setLoading(false);
    });
    void refresh();
    return () => {
      active = false;
      mountedRef.current = false;
      epochRef.current += 1;
      void offPromise.then((unlisten) => unlisten()).catch(() => undefined);
    };
  }, [oss, refresh]);

  return { status, loading, saving, error, refresh, save };
}
