import { useCallback, useEffect, useRef, useState } from 'react';

import { isOssMode } from './oss-mode.js';
import { INVALID_OSS_API_KEY } from './provider-key-validation.js';
import { latestProviderStatus } from './provider-status.js';
import {
  onOssProvidersChanged,
  ossProvidersGet,
  ossProvidersSave,
  type OssProvidersPatch,
  type OssProvidersStatus,
} from './oss-providers.js';

const LOAD_FAILED = "Couldn't load provider keys right now. Try again.";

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
  const readEpoch = useRef(0);
  const saveEpoch = useRef(0);

  const refresh = useCallback(async (): Promise<void> => {
    if (!isOssMode()) return;
    const epoch = ++readEpoch.current;
    const saveAtStart = saveEpoch.current;
    if (mountedRef.current) setLoading(true);
    try {
      const next = await ossProvidersGet();
      if (!mountedRef.current || epoch !== readEpoch.current) return;
      setStatus((current) => latestProviderStatus(current, next));
      if (saveEpoch.current === saveAtStart) setError(null);
    } catch {
      if (!mountedRef.current || epoch !== readEpoch.current) return;
      if (saveEpoch.current === saveAtStart) setError(LOAD_FAILED);
    } finally {
      if (mountedRef.current && epoch === readEpoch.current) {
        setLoading(false);
      }
    }
  }, []);

  const save = useCallback(async (patch: OssProvidersPatch): Promise<OssProvidersStatus | null> => {
    if (!isOssMode()) return null;
    const epoch = ++saveEpoch.current;
    if (mountedRef.current) {
      setSaving(true);
      setError(null);
    }
    try {
      const updated = await ossProvidersSave(patch);
      if (mountedRef.current && epoch === saveEpoch.current) {
        readEpoch.current += 1;
        setStatus((current) => latestProviderStatus(current, updated));
        setLoading(false);
        setError(null);
      }
      return updated;
    } catch (reason: unknown) {
      if (mountedRef.current && epoch === saveEpoch.current) {
        const invalidKey = typeof reason === 'object' && reason !== null && 'code' in reason && reason.code === 'invalid_api_key';
        setError(invalidKey
          ? INVALID_OSS_API_KEY
          : "Couldn't save provider keys right now. Try again.");
      }
      return null;
    } finally {
      if (mountedRef.current && epoch === saveEpoch.current) {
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
      readEpoch.current += 1;
      setStatus((current) => latestProviderStatus(current, next));
      setError((current) => current === LOAD_FAILED ? null : current);
      setLoading(false);
    });
    void refresh();
    return () => {
      active = false;
      mountedRef.current = false;
      readEpoch.current += 1;
      saveEpoch.current += 1;
      void offPromise.then((unlisten) => unlisten()).catch(() => undefined);
    };
  }, [oss, refresh]);

  return { status, loading, saving, error, refresh, save };
}
