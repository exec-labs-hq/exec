import { Switch } from '@astryxdesign/core/Switch';

import type { VoicePreferences } from '../../../../platform/tauri/voice-settings.js';
import { SettingsGroup, SettingsRow, SettingsSelect } from '../../primitives/public.js';
import { AUTO_LANGUAGE, languageOptions } from '../model/dictation.js';

/** Hold a key anywhere, speak, and the words are typed where the cursor is. */
export function DictationGroup({ preferences, onChange }: {
  preferences: VoicePreferences;
  onChange: (patch: Partial<VoicePreferences>) => void;
}): React.JSX.Element {
  // Dictation runs on the voice host, so it follows the voice switch as well as its own.
  const off = !preferences.dictation || !preferences.enabled;
  return (
    <SettingsGroup title="Dictation" labelledBy="voice-dictation-heading">
      <SettingsRow
        title="Dictate anywhere"
        description="Hold the key, speak, and let go. Exec types what you said into the app you are in. Until typing into other apps is allowed in Permissions, the words wait on a Copy button. Needs voice turned on. Audio is processed by Exec's voice service and is not kept."
        control={(
          <Switch
            label="Dictate anywhere"
            isLabelHidden
            size="sm"
            isDisabled={!preferences.enabled}
            value={preferences.dictation}
            onChange={(dictation: boolean) => onChange({ dictation })}
          />
        )}
      />
      <SettingsRow
        title="Language"
        description="Detecting automatically works across languages, including when you switch mid-sentence. Pick one if short phrases come out wrong."
        control={(
          <SettingsSelect
            ariaLabel="Dictation language"
            value={preferences.dictationLanguage ?? AUTO_LANGUAGE}
            disabled={off}
            onChange={(value) => onChange({ dictationLanguage: value === AUTO_LANGUAGE ? null : value })}
          >
            {languageOptions(preferences.dictationLanguage).map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </SettingsSelect>
        )}
      />
      <SettingsRow
        title="Dictation sounds"
        description="A soft sound when listening starts and stops."
        control={(
          <Switch
            label="Dictation sounds"
            isLabelHidden
            size="sm"
            isDisabled={off}
            value={preferences.dictationSounds}
            onChange={(dictationSounds: boolean) => onChange({ dictationSounds })}
          />
        )}
      />
    </SettingsGroup>
  );
}
