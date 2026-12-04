import { useState } from 'react';
import { Switch } from '@astryxdesign/core/Switch';

import { MicGlyph } from '../../../components/icons/index.js';
import { SettingsRowSkeleton } from '../../../components/skeletons/index.js';
import { useCoreEvent } from '../../../components/hooks/index.js';
import { showErrorToast } from '../../../components/toast.js';
import { restartExec } from '../../../platform/tauri/app.js';
import type { WakeStatus } from '../../../platform/tauri/event-contract.js';
import type { OssProviderId } from '../../../platform/oss/oss-providers.js';
import { activeDictationProvider } from '../../../platform/oss/provider-status.js';
import { isOssMode } from '../../../platform/oss/oss-mode.js';
import { useOssProviders } from '../../../platform/oss/useOssProviders.js';
import { useVoiceLauncherPreference } from '../../voice/public.js';
import {
  SettingsButton,
  SettingsError,
  SettingsGroup,
  SettingsHeader,
  SettingsRow,
  SettingsStatus,
} from '../primitives/public.js';
import { KeysAccessRow } from './components/KeysAccessRow.js';
import { DictationGroup } from './components/DictationGroup.js';
import { VoicePicker } from './components/VoicePicker.js';
import { VoiceHistorySettingsGroup } from './components/VoiceHistorySettingsGroup.js';
import { VoiceShortcutsGroup } from './components/VoiceShortcutsGroup.js';
import { VoiceStatusChip } from './components/VoiceStatusChip.js';
import { WakeWordRow } from './components/WakeWordRow.js';
import { needsRestart } from './model/preferences.js';
import { wakeOffered } from './model/wake.js';
import { useVoiceSettings } from './useVoiceSettings.js';

export interface VoiceSettingsPageProps {
  userId?: string | null;
  onOpenKey?: ((provider: OssProviderId) => void) | undefined;
}

/** Voice preferences and shortcuts. System access is managed in Permissions. */
export function VoiceSettingsPage({ onOpenKey, userId }: VoiceSettingsPageProps): React.JSX.Element {
  const ossMode = isOssMode();
  const oss = useOssProviders();
  const setup = ossMode ? oss.status : null;
  const dictationProvider = activeDictationProvider(setup);
  const { view, error, update, dismissError } = useVoiceSettings();
  const launcher = useVoiceLauncherPreference();
  const [heardWake, setHeardWake] = useState<{ state: WakeStatus; base: typeof view } | null>(null);
  useCoreEvent('voice:wake_status', ({ state }) => setHeardWake({ state, base: view }));
  const wakeStatus = heardWake?.base === view ? heardWake.state : (view?.wakeStatus ?? null);

  return (
    <>
      <SettingsHeader
        id="settings-section-heading"
        title="Voice and dictation"
        description="Talk, dictate, and hear replies across bots and projects."
        icon={MicGlyph}
        actions={view ? <VoiceStatusChip view={view} /> : undefined}
      />
      {error && <SettingsError title="Voice settings" message={error} onDismiss={dismissError} />}

      {setup && !setup.gemini.configured && (
        <SettingsGroup title="API key" labelledBy="voice-oss-key-heading">
          <SettingsRow
            title="Gemini API key required"
            description="Live voice calls and voice previews use your Gemini API key."
            control={(
              <div className="flex flex-wrap items-center gap-2">
                <SettingsStatus label="Not configured" tone="neutral" />
                {onOpenKey && (
                  <SettingsButton
                    label="Add Gemini key"
                    variant="primary"
                    onClick={() => onOpenKey('gemini')}
                  />
                )}
              </div>
            )}
          />
        </SettingsGroup>
      )}
      {!view ? (
        error ? (
          <p className="py-8 text-center type-caption text-muted-foreground">Voice settings unavailable.</p>
        ) : (
          <SettingsGroup>
            <SettingsRowSkeleton count={3} hasAvatar={false} />
          </SettingsGroup>
        )
      ) : (
        <>
          <SettingsGroup title="Voice controls" labelledBy="voice-on-heading">
            <SettingsRow
              title="Enable voice"
              description="Hold the talk keys to speak, or start a hands-free call. Audio is processed by Exec's voice service; requests go to your selected bot or project."
              control={(
                <Switch
                  label="Enable voice"
                  isLabelHidden
                  size="sm"
                  value={view.preferences.enabled}
                  onChange={(enabled: boolean) => update({ enabled })}
                />
              )}
            />
            {view.preferences.enabled && <KeysAccessRow />}
            {needsRestart(view) && (
              <SettingsRow
                title={view.preferences.enabled ? 'Restart to turn voice on' : 'Restart to turn voice off'}
                description="Voice starts and stops with Exec, so this applies the next time it opens."
                control={(
                  <SettingsButton
                    label="Restart Exec"
                    variant="primary"
                    onClick={() => {
                      void restartExec().catch(() => {
                        showErrorToast("Couldn't restart Exec automatically. Quit and reopen Exec manually.", 'voice:restart');
                      });
                    }}
                  />
                )}
              />
            )}
            <SettingsRow
              title="Floating voice widget"
              description="Keep a small shortcut above other apps. Click to talk, or drag it to any corner of your screen. Your microphone stays off until you start a call."
              control={<Switch label="Floating voice widget" isLabelHidden size="sm" value={launcher.enabled} onChange={launcher.setEnabled} />}
            />
            <SettingsRow
              title="Spoken replies"
              description="Hear replies and updates about your work. Turn off to use voice for dictation only."
              control={(
                <Switch
                  label="Spoken replies"
                  isLabelHidden
                  size="sm"
                  value={view.preferences.spokenReplies}
                  onChange={(spokenReplies: boolean) => update({ spokenReplies })}
                />
              )}
            />
            {wakeOffered(wakeStatus) && (
              <WakeWordRow
                wanted={view.preferences.wakeWord}
                voiceOn={view.preferences.enabled}
                status={wakeStatus}
                onChange={(wakeWord) => update({ wakeWord })}
              />
            )}
            <SettingsRow
              title="Voice sound"
              description="Used across all bots and projects. Press Play to preview a sound; a new choice applies to the current call right away."
            >
              <VoicePicker
                voices={view.voices}
                value={view.preferences.voice}
                disabled={!view.preferences.spokenReplies}
                onChange={(voice) => update({ voice })}
              />
            </SettingsRow>
          </SettingsGroup>

          <DictationGroup
            preferences={view.preferences}
            onChange={update}
            ossProvider={ossMode ? (setup ? dictationProvider : 'unknown') : undefined}
            ossSyncing={setup?.dictationSyncing === true}
            onOpenKey={onOpenKey}
          />

          {userId && <VoiceHistorySettingsGroup key={userId} userId={userId} />}

          <VoiceShortcutsGroup preferences={view.preferences} onChange={update} />
        </>
      )}
    </>
  );
}
