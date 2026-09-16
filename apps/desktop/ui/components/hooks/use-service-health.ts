import { useCallback, useEffect, useRef, useState } from 'react';
import { getServiceHealth, restartCoreService } from '../../platform/tauri/app.js';
import type { ServiceHealthPayload, ServiceName } from '../../platform/tauri/event-contract.js';
import { useCoreEvent } from './use-core-event.js';

export function useServiceHealth(): {
  health: Partial<Record<ServiceName, ServiceHealthPayload>>;
  refresh: () => Promise<ServiceHealthPayload[]>;
  restartCore: () => Promise<void>;
} {
  const [health, setHealth] = useState<Partial<Record<ServiceName, ServiceHealthPayload>>>({});
  const liveServices = useRef(new Set<ServiceName>());
  const apply = useCallback((value: ServiceHealthPayload): void => {
    setHealth((current) => ({ ...current, [value.service]: value }));
  }, []);
  const applyLive = useCallback((value: ServiceHealthPayload): void => {
    liveServices.current.add(value.service);
    apply(value);
  }, [apply]);

  useCoreEvent('service:health', applyLive);
  const refresh = useCallback(async (): Promise<ServiceHealthPayload[]> => {
    try {
      const values = await getServiceHealth();
      values.forEach((value) => {
        if (!liveServices.current.has(value.service)) apply(value);
      });
      return values;
    } catch {
      const unavailable: ServiceHealthPayload = {
        service: 'core',
        state: 'unavailable',
        message: 'Exec couldn’t start.',
        retryable: true,
      };
      apply(unavailable);
      return [unavailable];
    }
  }, [apply]);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const restartCore = useCallback(async (): Promise<void> => {
    apply({ service: 'core', state: 'recovering', message: 'Restarting Exec…', retryable: false });
    try {
      await restartCoreService();
    } catch {
      apply({ service: 'core', state: 'unavailable', message: 'Exec couldn’t start.', retryable: true });
    }
  }, [apply]);

  return { health, refresh, restartCore };
}
