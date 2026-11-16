import { Switch } from '@astryxdesign/core/Switch';

import { VoiceModeGlyph } from '../../../components/icons/index.js';
import { SettingsRowSkeleton } from '../../../components/skeletons/index.js';
import { restartExec } from '../../../platform/tauri/app.js';
import { useVoiceLauncherPreference } from '../../voice/public.js';
import {
  SettingsButton,
  SettingsError,
  SettingsGroup,
  SettingsHeader,
  SettingsRow,
} from '../primitives/public.js';
import { VoicePicker } from './components/VoicePicker.js';
import { VoiceShortcutsGroup } from './components/VoiceShortcutsGroup.js';
import { VoiceStatusChip } from './components/VoiceStatusChip.js';
import { activeVoiceName, needsRestart } from './model/preferences.js';
import { useVoiceSettings } from './useVoiceSettings.js';

/** Voice preferences and shortcuts. System access is managed in Permissions. */
export function VoiceSettingsPage(): React.JSX.Element {
  const { view, error, update, dismissError } = useVoiceSettings();
  const launcher = useVoiceLauncherPreference();
  // A different sound is still the same companion.
  const name = view ? activeVoiceName(view.preferences.voice) : 'your voice companion';

  return (
    <>
      <SettingsHeader
        id="settings-section-heading"
        title="Voice"
        description={`Talk to ${name}, your AI voice companion. Hold the talk key, and press Command with it for a hands-free call.`}
        icon={VoiceModeGlyph}
        actions={view ? <VoiceStatusChip view={view} /> : undefined}
      />
      {error && <SettingsError title="Voice settings" message={error} onDismiss={dismissError} />}

      {!view ? (
        !error && (
          <SettingsGroup>
            <SettingsRowSkeleton count={3} hasAvatar={false} />
          </SettingsGroup>
        )
      ) : (
        <>
          <SettingsGroup title={name} labelledBy="voice-on-heading">
            <SettingsRow
              title={`Talk to ${name}`}
              description={`${name} listens while you hold the talk keys, or until you end a hands-free call. What you say goes to Exec's voice service, and requests go to the selected coding conversation.`}
              control={(
                <Switch
                  label={`Talk to ${name}`}
                  isLabelHidden
                  size="sm"
                  value={view.preferences.enabled}
                  onChange={(enabled: boolean) => update({ enabled })}
                />
              )}
            />
            {needsRestart(view) && (
              <SettingsRow
                title={view.preferences.enabled ? 'Restart to turn voice on' : 'Restart to turn voice off'}
                description="Voice starts and stops with Exec, so this applies the next time it opens."
                control={<SettingsButton label="Restart Exec" variant="primary" onClick={() => void restartExec()} />}
              />
            )}
            <SettingsRow
              title="Floating voice widget"
              description="Keep a small shortcut above other apps. Click to talk, or drag it to any corner of your screen. Your microphone stays off until you start a call."
              control={<Switch label="Floating voice widget" isLabelHidden size="sm" value={launcher.enabled} onChange={launcher.setEnabled} />}
            />
            <SettingsRow
              title="Spoken replies"
              description={`${name} answers out loud and tells you what the agent found. Turn off to only turn your speech into text.`}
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
            <SettingsRow
              title="Spoken voice"
              description={`Choose how ${name} sounds with Gemini 3.8 Live. The default is friendly and energetic. Press play to hear a voice; a new choice applies to the current call right away.`}
            >
              <VoicePicker
                voices={view.voices}
                value={view.preferences.voice}
                disabled={!view.preferences.spokenReplies}
                onChange={(voice) => update({ voice })}
              />
            </SettingsRow>
          </SettingsGroup>

          <VoiceShortcutsGroup
            name={name}
            talkKeys={view.preferences.talkKeys}
            onChange={(talkKeys) => update({ talkKeys })}
          />
        </>
      )}
    </>
  );
}
