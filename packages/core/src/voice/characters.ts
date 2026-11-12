/**
 * The people-facing character of each voice: the name the person sees in Settings and the name the
 * voice answers to.
 *
 * Why: the picker and the spoken call must never disagree. If someone picks "Willow", Settings shows
 * Willow and the voice says "I'm Willow". So one table owns the names, the Settings page reads it, and
 * the session instructions are built from it. A provider voice id is never shown or spoken as a name.
 * How it fits: `liveInstructions` reads `characterName`; the desktop's voice settings read the rest.
 *
 * Plain English: one list of voice names, used by both the screen and the call.
 */

export interface VoiceCharacter {
  name: string;
  /** A few words on how it sounds, for the picker. */
  trait: string;
}

/** The voice Exec uses when none is chosen. Choosing it saves no voice, so the default can change later. */
export const DEFAULT_VOICE = 'cedar';

export const VOICE_CHARACTERS: Readonly<Record<string, VoiceCharacter>> = {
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

/** The name a voice answers to, or null for a voice with no character of ours. */
export function characterName(voice: string | null): string | null {
  return (voice !== null && Object.hasOwn(VOICE_CHARACTERS, voice) ? VOICE_CHARACTERS[voice]?.name : undefined) ?? null;
}
