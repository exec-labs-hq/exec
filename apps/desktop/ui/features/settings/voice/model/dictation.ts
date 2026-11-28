import type { DictateKey } from '../../../../platform/tauri/voice-settings.js';

/** The keys on offer. The first is the default, and the order mirrors `DictateKey` natively. */
export const DICTATE_KEY_OPTIONS: ReadonlyArray<{ value: DictateKey; label: string }> = [
  { value: 'left_control', label: 'Left Control' },
  { value: 'right_control', label: 'Right Control' },
];

/** The keycap for the dictation key. The side is part of the name, because the side is the choice. */
export function dictateKeycaps(key: DictateKey): ReadonlyArray<{ symbol: string; name: string }> {
  return [{ symbol: '⌃', name: key === 'right_control' ? 'right control' : 'left control' }];
}

/** `null` is "detect it from what is said", which handles mixed languages best. */
export const AUTO_LANGUAGE = '';

/** Languages on offer. Any valid tag already saved is still shown, so a choice is never silently lost. */
const LANGUAGES: ReadonlyArray<readonly [string, string]> = [
  ['en', 'English'], ['hi', 'Hindi'], ['ta', 'Tamil'], ['te', 'Telugu'], ['bn', 'Bengali'], ['mr', 'Marathi'],
  ['gu', 'Gujarati'], ['kn', 'Kannada'], ['ml', 'Malayalam'], ['pa', 'Punjabi'], ['ur', 'Urdu'],
  ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['pt', 'Portuguese'], ['it', 'Italian'],
  ['nl', 'Dutch'], ['ru', 'Russian'], ['tr', 'Turkish'], ['ar', 'Arabic'], ['id', 'Indonesian'],
  ['ja', 'Japanese'], ['ko', 'Korean'], ['zh', 'Chinese'],
];

export function languageOptions(saved: string | null): ReadonlyArray<{ value: string; label: string }> {
  const options = [{ value: AUTO_LANGUAGE, label: 'Detect automatically' }, ...LANGUAGES.map(([value, label]) => ({ value, label }))];
  return saved !== null && !options.some((option) => option.value === saved) ? [...options, { value: saved, label: saved }] : options;
}
