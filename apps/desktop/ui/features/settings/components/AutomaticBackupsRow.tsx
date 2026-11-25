import { Switch } from '@astryxdesign/core/Switch';
import { useEffect, useRef, useState } from 'react';

import { BACKUP_INTERVAL_OPTIONS, type BackupPreferences } from '../../../entities/workspace/model/storage.js';
import { getBackupPreferences, updateBackupPreferences } from '../../../platform/tauri/privacy.js';
import { SettingsButton, SettingsError, SettingsRow, SettingsSelect, SettingsStatus } from '../primitives/public.js';

export function AutomaticBackupsRow(): React.JSX.Element {
  const [preferences, setPreferences] = useState<BackupPreferences | null>(null);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    void getBackupPreferences().then((value) => {
      if (active) setPreferences(value);
    }, () => {
      if (active) {
        setLoadFailed(true);
        setError('Could not read the backup preference. Try again.');
      }
    });
    return () => { active = false; };
  }, [loadAttempt]);

  const change = async (patch: Partial<BackupPreferences>): Promise<void> => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setError(null);
    try {
      setPreferences(await updateBackupPreferences(patch));
    } catch {
      setPreferences(null);
      setLoadAttempt((attempt) => attempt + 1);
      setError('Could not save backup settings. Try again.');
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
      {error && <SettingsError title="Automatic backups" message={error} onDismiss={() => setError(null)} />}
      <SettingsRow
        title="Automatic backups"
        description="Keep one verified copy of the Exec database on this device."
        control={preferences === null ? (
          loadFailed ? <SettingsButton label="Try again" onClick={retry} /> : <SettingsStatus label="Loading" tone="neutral" />
        ) : (
          <Switch
            label="Automatic backups"
            isLabelHidden
            size="sm"
            value={preferences.enabled}
            isLoading={saving}
            isDisabled={saving}
            onChange={(enabled) => void change({ enabled })}
          />
        )}
      />
      {preferences?.enabled && (
        <SettingsRow
          title="Backup frequency"
          description="Exec replaces your backup between agent runs when it's due."
          control={(
            <SettingsSelect
              ariaLabel="Backup frequency"
              value={String(preferences.interval_days)}
              disabled={saving}
              onChange={(value) => {
                const intervalDays = BACKUP_INTERVAL_OPTIONS.find((days) => String(days) === value);
                if (intervalDays !== undefined) void change({ interval_days: intervalDays });
              }}
            >
              {BACKUP_INTERVAL_OPTIONS.map((days) => <option key={days} value={days}>Every {days} days</option>)}
            </SettingsSelect>
          )}
        />
      )}
    </>
  );
}
