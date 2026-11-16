import { characterName, DEFAULT_VOICE, VOICE_CHARACTERS } from '../../../../../../../packages/core/src/voice/characters.js';
import type { TalkKeys, VoicePreferences, VoiceSettingsView } from '../../../../platform/tauri/voice-settings.js';

export { DEFAULT_VOICE };

type Modifier = 'option' | 'command';
type Side = 'left' | 'right';

/** What each keycap shows. The side is part of the name, because the side is the choice. */
const keycap = (side: Side, key: Modifier): { symbol: string; name: string } => ({
  symbol: key === 'option' ? '⌥' : '⌘',
  name: `${side} ${key}`,
});

/** The keys on offer. The first is the default, and the order mirrors `TalkKeys::ALL` natively. */
export const TALK_KEYS_OPTIONS: ReadonlyArray<{ value: TalkKeys; label: string; side: Side }> = [
  { value: 'left_option', label: 'Left Option', side: 'left' },
  { value: 'right_option', label: 'Right Option', side: 'right' },
];

const sideOf = (talkKeys: TalkKeys): Side =>
  (TALK_KEYS_OPTIONS.find((candidate) => candidate.value === talkKeys) ?? TALK_KEYS_OPTIONS[0]!).side;

/** The key held to talk. */
export function talkKeycaps(talkKeys: TalkKeys): ReadonlyArray<{ symbol: string; name: string }> {
  return [keycap(sideOf(talkKeys), 'option')];
}

/** The keys for hands-free: the talk key held, then the Command key beside it pressed. */
export function handsFreeKeycaps(talkKeys: TalkKeys): ReadonlyArray<{ symbol: string; name: string }> {
  const side = sideOf(talkKeys);
  return [keycap(side, 'option'), keycap(side, 'command')];
}

/** The name shown for a voice. An unknown voice is never shown by its provider name. */
export function voiceName(voice: string): string {
  return Object.hasOwn(VOICE_CHARACTERS, voice) ? VOICE_CHARACTERS[voice]?.name ?? 'Another voice' : 'Another voice';
}

/** A few words on how a voice sounds. */
export function voiceTrait(voice: string): string {
  return Object.hasOwn(VOICE_CHARACTERS, voice) ? VOICE_CHARACTERS[voice]?.trait ?? '' : '';
}

/** Spoken identity stays Baymax when the person chooses a different sound. */
export function activeVoiceName(saved: string | null): string {
  return characterName(saved) ?? 'Baymax';
}

/** The same preferences with some fields changed. */
export function withPatch(preferences: VoicePreferences, patch: Partial<VoicePreferences>): VoicePreferences {
  return { ...preferences, ...patch };
}

/** Voice starts and stops with the app, so a differing choice only applies after a restart. */
export function needsRestart(view: VoiceSettingsView): boolean {
  return view.preferences.enabled !== view.active;
}

/** One short word for the state of voice, for the header chip. */
export function voiceState(view: VoiceSettingsView): 'running' | 'restart' | 'off' {
  if (needsRestart(view)) return 'restart';
  return view.active ? 'running' : 'off';
}
