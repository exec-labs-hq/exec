/** Small pure helpers for the spoken call. */
import { LIVE_BYTES_PER_MS } from './protocol.js';

/** Finish a closed microphone turn with the service's usual short silence tail. */
export function sendSilence(session: { sendAudio(pcm: Buffer): boolean | void }, ms: number): boolean {
  const chunk = Buffer.alloc(100 * LIVE_BYTES_PER_MS);
  for (let sent = 0; sent < ms; sent += 100) {
    if (session.sendAudio(chunk) === false) return false;
  }
  return true;
}

/** The instruction that makes the voice say one lesson line verbatim. */
export const narrationRequest = (text: string): string =>
  `Say this to the person, word for word, and nothing else: "${text.replace(/"/g, "'")}"`;

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
