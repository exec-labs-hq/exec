import type { WakeStatus } from '../../../../platform/tauri/event-contract.js';

/** The wake phrase row is offered only once the voice host says this build can listen for it. */
export const wakeOffered = (status: WakeStatus | null): boolean => status !== null && status !== 'unsupported';

/**
 * What the row says. The setting alone is not the truth (the model may still be downloading, or
 * may have failed), so the host's status decides the words once the person has turned it on.
 */
export function wakeDescription(wanted: boolean, voiceOn: boolean, status: WakeStatus | null): string {
  if (!voiceOn) return 'Turn on voice to use this.';
  if (wanted && status === 'preparing') return 'Getting ready. A small speech model is downloading, once.';
  if (wanted && status === 'needs_microphone') {
    return 'Exec needs microphone access first. Allow it in Permissions, and listening starts on its own.';
  }
  if (wanted && status === 'unavailable') {
    return "Couldn't start listening. Check your connection, then turn this off and on again.";
  }
  if (wanted && status === 'listening') {
    return 'Listening for "Hey Exec". Your microphone stays open to Exec on this Mac, and nothing leaves it until you say the phrase.';
  }
  return 'Say "Hey Exec" to start a hands-free call with your latest bot, while Exec is open. Exec listens on this Mac only, and nothing leaves it until you say the phrase.';
}
