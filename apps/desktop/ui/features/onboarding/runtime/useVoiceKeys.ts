import { useEffect, useState } from 'react';

import { createLogger } from '../../../platform/logging/index.js';
import { voiceSettingsGet } from '../../../platform/tauri/voice-settings.js';
import { DEFAULT_VOICE_KEYS, type VoiceKeys } from '../model/voice-keys.js';

const log = createLogger('onboarding');

/**
 * The keys this Mac actually uses, so onboarding never teaches a key someone changed in Settings.
 * Shows the native defaults until the one read lands, and keeps them if it fails.
 */
export function useVoiceKeys(): VoiceKeys {
  const [keys, setKeys] = useState<VoiceKeys>(DEFAULT_VOICE_KEYS);
  useEffect(() => {
    let live = true;
    voiceSettingsGet()
      .then(({ preferences, active }) => {
        if (!live) return;
        setKeys({
          talkKeys: preferences.talkKeys,
          dictateKey: preferences.dictateKey,
          screenTool: preferences.screenTool,
          // `active` is whether voice runs now; a changed switch waits for a restart.
          voiceOn: active,
          dictationOn: active && preferences.dictation,
        });
      })
      // The defaults are what a new Mac uses, so this is not worth a toast or a persisted event.
      .catch(() => log.info('voice keys unavailable, showing defaults'));
    return () => {
      live = false;
    };
  }, []);
  return keys;
}
