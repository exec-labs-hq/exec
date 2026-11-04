import { useCallback, useEffect, useRef, useState } from 'react';

import { orchestrationGetSettings, subscribeOrchestrationSettings } from '../api/settings.js';

/** Presentation only. Native admission still decides whether a chat may delegate. */
export function useSwarmAvailability(offered: boolean, agentReason: string | null) {
  const [settingsReason, setSettingsReason] = useState<string | null>('Checking delegation settings.');
  const generation = useRef(0);
  const refreshAvailability = useCallback((): void => {
    if (!offered) return;
    const current = ++generation.current;
    void orchestrationGetSettings().then(
      settings => {
        if (generation.current === current) setSettingsReason(settings.delegationEnabled
          ? null : 'Delegation is off in Settings.');
      },
      () => {
        if (generation.current === current) setSettingsReason('Delegation settings are unavailable. Try again.');
      },
    );
  }, [offered]);
  useEffect(() => {
    if (!offered) return;
    refreshAvailability();
    const unsubscribe = subscribeOrchestrationSettings(settings => {
      generation.current += 1;
      setSettingsReason(settings.delegationEnabled ? null : 'Delegation is off in Settings.');
    });
    window.addEventListener('focus', refreshAvailability);
    return () => { generation.current += 1; unsubscribe(); window.removeEventListener('focus', refreshAvailability); };
  }, [offered, refreshAvailability]);
  return { disabledReason: agentReason ?? settingsReason, refreshAvailability };
}
