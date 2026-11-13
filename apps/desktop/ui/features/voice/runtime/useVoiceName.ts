import { useSyncExternalStore } from 'react';

import { characterName, DEFAULT_VOICE } from '../../../../../../packages/core/src/voice/characters.js';
import { savedVoice, subscribeSavedVoice } from '../../../platform/tauri/voice-settings.js';
import { voiceLabels, type VoiceLabels } from '../model/voice-labels.js';

/**
 * The name of the voice in use and the lines that carry it. It is the name the voice answers to on a
 * call (see `characters.ts`), follows a change made in Settings, and is the default voice's name until
 * preferences have been read, which the voice runtime does at startup.
 */
export function useVoiceName(): { name: string; labels: VoiceLabels } {
  const voice = useSyncExternalStore(subscribeSavedVoice, savedVoice, savedVoice);
  const name = characterName(voice ?? DEFAULT_VOICE) ?? 'Exec';
  return { name, labels: voiceLabels(name) };
}
