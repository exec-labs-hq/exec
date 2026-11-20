/**
 * Exec's sound presets. Settings show the preset name, while every spoken identity is Exec.
 * Provider IDs are persisted for selection and never presented as identities or bot names.
 */

export interface VoiceCharacter {
  /** The preset label shown in Settings, never a spoken identity. */
  name: string;
  /** A few words on how it sounds, for the picker. */
  trait: string;
}

/** The one spoken identity of every voice preset. */
export const VOICE_IDENTITY = 'Exec';

/** The voice Exec uses when none is chosen. Choosing it saves no voice, so the default can change later. */
export const DEFAULT_VOICE = 'Puck';

export const VOICE_CHARACTERS: Readonly<Record<string, VoiceCharacter>> = {
  Puck: { name: 'Default', trait: 'Friendly and energetic, the default' },
  Achird: { name: 'Juno', trait: 'Easy company, always curious' },
  Zephyr: { name: 'Nova', trait: 'A spark of wit and expression' },
  Aoede: { name: 'Orbit', trait: 'Unhurried, with an easy rhythm' },
  Kore: { name: 'Knox', trait: 'Composed, direct and grounded' },
  Fenrir: { name: 'Bolt', trait: 'Big reactions, quick energy' },
  Leda: { name: 'Pip', trait: 'Playful, with a lighter touch' },
  Charon: { name: 'Atlas', trait: 'A thoughtful, measured presence' },
  Sulafat: { name: 'Ember', trait: 'A little warmth for a long day' },
  Vindemiatrix: { name: 'Halo', trait: 'Soft edges and quiet confidence' },
};

const LEGACY_VOICES = new Set([
  'marin', 'cedar', 'alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse',
]);

/** Legacy configuration follows the new default; unknown explicit IDs still fail validation. */
export function normalizeLegacyVoice(voice: string): string {
  return LEGACY_VOICES.has(voice) ? DEFAULT_VOICE : voice;
}

/** Every supported preset speaks as Exec. An unset choice follows the default. */
export function characterName(voice: string | null): string | null {
  return Object.hasOwn(VOICE_CHARACTERS, voice ?? DEFAULT_VOICE) ? VOICE_IDENTITY : null;
}
