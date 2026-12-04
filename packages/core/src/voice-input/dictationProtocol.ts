/**
 * Dictation NDJSON message contracts for the Voice Input Host seam.
 *
 * Dictation is hold-to-talk speech typed into whatever app has focus. The desktop owns the key,
 * the overlay and the paste; this host only captures the microphone and returns one final text
 * per take. A take is one `dictation_start` and one `dictation_stop`, and every answer names it.
 */

/** Keep the microphone open and stream this take's speech. `language` is a BCP-47 tag; absent detects it. */
export interface DictationStartMessage {
  t: 'dictation_start';
  take_id: string;
  language?: string;
}

/** The key was released, or the time cap was reached: finish the take and report its text. */
export interface DictationStopMessage {
  t: 'dictation_stop';
  take_id: string;
}

/** Drop the take being captured, with no result. */
export interface DictationCancelMessage {
  t: 'dictation_cancel';
}

/** Send the audio of a take that failed once more. Only the latest failed take is kept. */
export interface DictationRetryMessage {
  t: 'dictation_retry';
  take_id: string;
}

/** The final text of a take. `text` is empty when nothing was heard. */
export interface DictationResultMessage {
  t: 'dictation_result';
  take_id: string;
  text: string;
}

/**
 * Why a take produced no text: a closed set, never provider wording. `key` is a self-hosted
 * provider key the provider refused (wrong, revoked or out of credit), so the fix is in Settings.
 */
export type DictationFailure = 'mic' | 'auth' | 'key' | 'offline' | 'timeout' | 'upstream';

export interface DictationFailedMessage {
  t: 'dictation_failed';
  take_id: string;
  reason: DictationFailure;
}
