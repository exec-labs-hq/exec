import { Switch } from '@astryxdesign/core/Switch';

import type { OssProviderId } from '../../../../platform/oss/oss-providers.js';
import type { VoicePreferences } from '../../../../platform/tauri/voice-settings.js';
import { SettingsButton, SettingsGroup, SettingsRow, SettingsSelect, SettingsStatus } from '../../primitives/public.js';
import { AUTO_LANGUAGE, languageOptions } from '../model/dictation.js';

const PROVIDER_DETAILS: Record<OssProviderId, { title: string; description: string }> = {
  gemini: { title: 'Google Gemini', description: 'Audio is sent to Google as you speak.' },
  openrouter: { title: 'OpenRouter', description: 'Audio is sent to OpenRouter when you release the dictation shortcut.' },
};

const DICTATION_DESCRIPTION = 'Hold the key, speak, and let go. Exec types what you said into the app you are in. Until typing into other apps is allowed in Permissions, the words wait on a Copy button. Needs voice turned on.';

/** Hold a key anywhere, speak, and the words are typed where the cursor is. */
export function DictationGroup({ preferences, onChange, ossProvider, ossSyncing = false, onOpenKey }: {
  preferences: VoicePreferences;
  onChange: (patch: Partial<VoicePreferences>) => void;
  /** Undefined outside OSS mode. Null means status loaded and both keys are missing. */
  ossProvider?: OssProviderId | 'unknown' | null | undefined;
  /** The saved key is not confirmed by the local API yet, so dictation is not using it. */
  ossSyncing?: boolean | undefined;
  onOpenKey?: ((provider: OssProviderId) => void) | undefined;
}): React.JSX.Element {
  // Dictation runs on the voice host, so it follows the voice switch as well as its own.
  const off = !preferences.dictation || !preferences.enabled;
  const provider = ossProvider && ossProvider !== 'unknown' ? PROVIDER_DETAILS[ossProvider] : null;
  return (
    <SettingsGroup title="Dictation" labelledBy="voice-dictation-heading">
      <SettingsRow
        title="Dictate anywhere"
        description={ossProvider === undefined
          ? `${DICTATION_DESCRIPTION} Audio is processed by Exec's voice service and is not kept.`
          : DICTATION_DESCRIPTION}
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
      {ossProvider !== undefined && ossProvider !== 'unknown' && (
        <SettingsRow
          title="Dictation provider"
          description={provider
            ? `${provider.description}${ossSyncing ? ' Exec is still applying your new key.' : ''}`
            : 'Add an OpenRouter or Gemini API key to use dictation.'}
          control={provider
            ? (
              <>
                {ossSyncing && <SettingsStatus label="Applying" tone="attention" />}
                <SettingsStatus label={provider.title} tone="neutral" />
              </>
            )
            : onOpenKey && <SettingsButton label="Add OpenRouter key" onClick={() => onOpenKey('openrouter')} />}
        />
      )}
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
