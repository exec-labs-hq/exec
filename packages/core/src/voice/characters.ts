/**
 * Baymax's voice variants. Settings show the variant, while every spoken identity stays Baymax.
 * Provider IDs are persisted for selection and never presented as character names.
 */

export interface VoiceCharacter {
  /** The variant label shown in Settings, not a different spoken identity. */
  name: string;
  /** A few words on how it sounds, for the picker. */
  trait: string;
}

/** The voice Exec uses when none is chosen. Choosing it saves no voice, so the default can change later. */
export const DEFAULT_VOICE = 'Puck';

export const VOICE_CHARACTERS: Readonly<Record<string, VoiceCharacter>> = {
  Puck: { name: 'Baymax', trait: 'Friendly and energetic, the default' },
  Achird: { name: 'Baymax Juno', trait: 'Easy company, always curious' },
  Zephyr: { name: 'Baymax Nova', trait: 'A spark of wit and expression' },
  Aoede: { name: 'Baymax Orbit', trait: 'Unhurried, with an easy rhythm' },
  Kore: { name: 'Baymax Knox', trait: 'Composed, direct and grounded' },
  Fenrir: { name: 'Baymax Bolt', trait: 'Big reactions, quick energy' },
  Leda: { name: 'Baymax Pip', trait: 'Playful, with a lighter touch' },
  Charon: { name: 'Baymax Atlas', trait: 'A thoughtful, measured presence' },
  Sulafat: { name: 'Baymax Ember', trait: 'A little warmth for a long day' },
  Vindemiatrix: { name: 'Baymax Halo', trait: 'Soft edges and quiet confidence' },
};

const LEGACY_VOICES = new Set([
  'marin', 'cedar', 'alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse',
]);

/** Legacy configuration follows the new default; unknown explicit IDs still fail validation. */
export function normalizeLegacyVoice(voice: string): string {
  return LEGACY_VOICES.has(voice) ? DEFAULT_VOICE : voice;
}

/** Every supported variant is Baymax. An unset choice follows the default. */
export function characterName(voice: string | null): string | null {
  return Object.hasOwn(VOICE_CHARACTERS, voice ?? DEFAULT_VOICE) ? 'Baymax' : null;
}
