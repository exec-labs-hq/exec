import type { DictationPillName } from '../../../platform/tauri/dictation.js';

/** The status word for each state, the same short form the voice call uses. */
export const DICTATION_WORDS: Record<DictationPillName, string> = {
  listening: 'Dictating',
  warning: 'Almost out of time',
  transcribing: 'Writing',
  inserted: 'Pasted',
  no_field: 'Copied',
  failed: "Didn't work",
  failed_expired: "Didn't work",
  not_configured: 'Not configured',
};

/** The quiet second line: what happens next, or where the words went. */
export const DICTATION_DETAIL: Record<DictationPillName, string> = {
  listening: 'Release the key to paste',
  warning: 'Dictation ends in 15 seconds',
  transcribing: 'Turning speech into text',
  inserted: 'Into the field you were typing in',
  no_field: 'No text field open - press ⌘V to paste',
  failed: 'Try again, or dismiss it',
  failed_expired: 'Hold the key to try again',
  not_configured: 'Add an API key in Settings',
};

/** What a screen reader hears. */
export const DICTATION_SPOKEN: Record<DictationPillName, string> = {
  listening: 'Dictating. Release the key to paste.',
  warning: 'Dictation ends in 15 seconds',
  transcribing: 'Writing what you said',
  inserted: 'Pasted',
  no_field: 'No text field was open, so what you said is copied to your clipboard',
  failed: "Dictation didn't work. Try again, or dismiss it.",
  failed_expired: "Dictation didn't work. Hold the dictation key to try again.",
  not_configured: 'Dictation has not been configured. Open Settings to add an OpenRouter or Gemini API key.',
};
