import { Switch } from '@astryxdesign/core/Switch';
import { useEffect, useState } from 'react';

import { getAutomaticBackups, setAutomaticBackups } from '../../../platform/tauri/privacy.js';
import { SettingsButton, SettingsError, SettingsRow, SettingsStatus } from '../primitives/public.js';

export function AutomaticBackupsRow(): React.JSX.Element {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    void getAutomaticBackups().then((value) => {
      if (active) setEnabled(value);
    }, () => {
      if (active) {
        setLoadFailed(true);
        setError('Could not read the backup preference. Try again.');
      }
    });
    return () => { active = false; };
  }, [loadAttempt]);

  const change = async (value: boolean): Promise<void> => {
    setSaving(true);
    setError(null);
    try {
      setEnabled(await setAutomaticBackups(value));
    } catch {
      setEnabled(null);
      setLoadAttempt((attempt) => attempt + 1);
      setError('Could not save the backup preference. Try again.');
    } finally {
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
      {error && <SettingsError title="Automatic backups" message={error} onDismiss={() => setError(null)} />}
      <SettingsRow
        title="Automatic backups"
        description="Keep one verified copy of the Exec database on this device and update it daily between agent runs."
        control={enabled === null ? (
          loadFailed ? <SettingsButton label="Try again" onClick={retry} /> : <SettingsStatus label="Loading" tone="neutral" />
        ) : (
          <Switch
            label="Automatic backups"
            isLabelHidden
            size="sm"
            value={enabled}
            isLoading={saving}
            isDisabled={saving}
            onChange={(value) => void change(value)}
          />
        )}
      />
    </>
  );
}
