import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Switch } from '@astryxdesign/core/Switch';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useCoreEvent } from '../../../../components/hooks/index.js';
import { SettingsRowSkeleton } from '../../../../components/skeletons/index.js';
import { showErrorToast } from '../../../../components/toast.js';
import {
  clearVoiceHistory,
  getVoiceHistoryStatus,
  setVoiceHistoryEnabled,
  type VoiceHistoryStatus,
} from '../../../../platform/tauri/voice-history.js';
import { SettingsButton, SettingsError, SettingsGroup, SettingsRow } from '../../primitives/public.js';

export function VoiceHistorySettingsGroup({ userId }: { userId: string }): React.JSX.Element {
  const [status, setStatus] = useState<VoiceHistoryStatus>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [pending, setPending] = useState<'clear' | 'toggle'>();
  const [confirmClear, setConfirmClear] = useState(false);
  const lifetime = useRef<AbortController | null>(null);
  const generation = useRef(0);
  const mutation = useRef(false);

  const refresh = useCallback(async () => {
    const signal = lifetime.current?.signal;
    const request = ++generation.current;
    setLoadFailed(false);
    try {
      const next = await getVoiceHistoryStatus(userId);
      if (!signal?.aborted && request === generation.current) setStatus(next);
    } catch {
      if (!signal?.aborted && request === generation.current) setLoadFailed(true);
    }
  }, [userId]);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void refresh();
    return () => controller.abort();
  }, [refresh]);

  useCoreEvent('voice-history:changed', () => {
    if (!mutation.current) void refresh();
  });

  const save = async (action: 'clear' | 'toggle', enabled?: boolean): Promise<void> => {
    if (mutation.current) return;
    const signal = lifetime.current?.signal;
    mutation.current = true;
    setPending(action);
    try {
      if (action === 'clear') await clearVoiceHistory(userId);
      else await setVoiceHistoryEnabled(userId, enabled === true);
      if (signal?.aborted) return;
      if (action === 'clear') setConfirmClear(false);
      await refresh();
    } catch {
      if (!signal?.aborted) {
        showErrorToast(action === 'clear'
          ? "Couldn't clear voice history. Try again."
          : "Couldn't save your voice history preference. Try again.", 'voice-history:settings');
      }
    } finally {
      mutation.current = false;
      if (!signal?.aborted) setPending(undefined);
    }
  };

  return (
    <SettingsGroup title="Voice history" labelledBy="voice-history-settings-heading">
      {loadFailed && (
        <>
          <SettingsError title="Voice history" message="Couldn't load voice history settings." />
          <SettingsRow
            title="Voice history settings unavailable"
            control={<SettingsButton label="Retry" onClick={() => void refresh()} />}
          />
        </>
      )}
      {!status && !loadFailed && <SettingsRowSkeleton count={2} hasAvatar={false} />}
      {status && (
        <>
          <SettingsRow
            title="Save voice history"
            description="Keep transcripts from Voice calls and dictation on this device. Turning this off keeps your existing history."
            control={(
              <Switch
                label="Save voice history"
                isLabelHidden
                size="sm"
                value={status.enabled}
                isDisabled={pending !== undefined}
                onChange={(enabled: boolean) => void save('toggle', enabled)}
              />
            )}
          />
          <SettingsRow
            title="Clear saved transcripts"
            description="Remove all saved Voice and dictation transcripts for this account from this device."
            control={<SettingsButton label="Clear history" variant="danger" disabled={!status.hasEntries || pending !== undefined} onClick={() => setConfirmClear(true)} />}
          />
        </>
      )}
      <AlertDialog
        isOpen={confirmClear}
        onOpenChange={(open) => { if (!open && pending !== 'clear') setConfirmClear(false); }}
        title="Clear voice history?"
        description="This permanently removes this account’s saved Voice and dictation transcripts from this device."
        actionLabel="Clear history"
        actionVariant="destructive"
        isActionLoading={pending === 'clear'}
        onAction={() => void save('clear')}
      />
    </SettingsGroup>
  );
}
