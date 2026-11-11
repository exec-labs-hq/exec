import type { TalkKeys, VoicePreferences, VoiceSettingsView } from '../../../../platform/tauri/voice-settings.js';

type Modifier = 'option' | 'command' | 'control';

/** What each keycap shows. Right-hand only, which is the point, so the cap says so. */
export const KEYCAPS: Readonly<Record<Modifier, { symbol: string; name: string }>> = {
  option: { symbol: '⌥', name: 'right option' },
  command: { symbol: '⌘', name: 'right command' },
  control: { symbol: '⌃', name: 'right control' },
};

/** The pairs on offer. The first is the default, and the order mirrors `TalkKeys::ALL` natively. */
export const TALK_KEYS_OPTIONS: ReadonlyArray<{ value: TalkKeys; label: string; keys: readonly [Modifier, Modifier] }> = [
  { value: 'option_command', label: 'Option + Command', keys: ['option', 'command'] },
  { value: 'option_control', label: 'Option + Control', keys: ['option', 'control'] },
  { value: 'command_control', label: 'Command + Control', keys: ['command', 'control'] },
];

/** The two keycaps for a choice. */
export function talkKeycaps(talkKeys: TalkKeys): ReadonlyArray<{ symbol: string; name: string }> {
  const option = TALK_KEYS_OPTIONS.find((candidate) => candidate.value === talkKeys) ?? TALK_KEYS_OPTIONS[0]!;
  return option.keys.map((key) => KEYCAPS[key]);
}

/** What the person sees for each voice: a name of ours and a few words on how it sounds. */
const VOICE_CHARACTER: Readonly<Record<string, { name: string; trait: string }>> = {
  ash: { name: 'Haven', trait: 'Light and calm' },
  marin: { name: 'Willow', trait: 'Warm and clear' },
  cedar: { name: 'Baymax', trait: 'Soft, gentle and even, the original' },
  alloy: { name: 'Sol', trait: 'Neutral and even' },
  ballad: { name: 'Ember', trait: 'Gentle and expressive' },
  coral: { name: 'Dawn', trait: 'Friendly and bright' },
  echo: { name: 'Drift', trait: 'Smooth and measured' },
  sage: { name: 'Hush', trait: 'Quiet and reassuring' },
  shimmer: { name: 'Lumen', trait: 'Light and soft' },
  verse: { name: 'Spark', trait: 'Lively and warm' },
};

/** The voice Exec uses when none is chosen. It is shown as Baymax, and choosing it saves no voice so the default can change later. */
export const DEFAULT_VOICE = 'cedar';

/** The name shown for a voice. An unknown voice is never shown by its provider name. */
export function voiceName(voice: string): string {
  return VOICE_CHARACTER[voice]?.name ?? 'Another voice';
}

/** A few words on how a voice sounds. */
export function voiceTrait(voice: string): string {
  return VOICE_CHARACTER[voice]?.trait ?? '';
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
