import { Switch } from '@astryxdesign/core/Switch';
import { useEffect, useRef, useState } from 'react';

import { getUsageDataStatus, setUsageDataEnabled, type UsageDataStatus } from '../../../platform/tauri/privacy.js';
import { SettingsButton, SettingsError, SettingsRow, SettingsStatus } from '../primitives/public.js';

/** The person's choice to share anonymous usage data. On by default; turning it off also discards what has not been sent. */
export function UsageDataRow(): React.JSX.Element {
  const [status, setStatus] = useState<UsageDataStatus | null>(null);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    void getUsageDataStatus().then((value) => {
      if (active) setStatus(value);
    }, () => {
      if (active) {
        setLoadFailed(true);
        setError('Could not read the usage data setting. Try again.');
      }
    });
    return () => { active = false; };
  }, [loadAttempt]);

  const change = async (next: boolean): Promise<void> => {
    if (inFlight.current || status?.lockedByEnvironment) return;
    inFlight.current = true;
    setSaving(true);
    setError(null);
    try {
      setStatus(await setUsageDataEnabled(next));
    } catch {
      setError('Could not save the usage data setting. Try again.');
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  const retry = (): void => {
    setError(null);
    setLoadFailed(false);
    setLoadAttempt((attempt) => attempt + 1);
  };

  return (
    <>
      {error && <SettingsError title="Usage data" message={error} onDismiss={() => setError(null)} />}
      <SettingsRow
        title="Share usage data"
        description="Counts and timings, such as which features you open and how long things take. Never your conversations, files, or prompts."
        hint={status?.lockedByEnvironment ? 'Turned off by your environment settings.' : undefined}
        control={status === null ? (
          loadFailed ? <SettingsButton label="Try again" onClick={retry} /> : <SettingsStatus label="Loading" tone="neutral" />
        ) : (
          <Switch
            label="Share usage data"
            isLabelHidden
            size="sm"
            value={status.lockedByEnvironment ? false : status.enabled}
            isLoading={saving}
            isDisabled={saving || status.lockedByEnvironment}
            onChange={(next) => void change(next)}
          />
        )}
      />
    </>
  );
}
