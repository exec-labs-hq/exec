/**
 * TTS connector interface (PRD §6.4) — our wrapper, no framework.
 *
 * One adapter per provider so providers swap freely behind the dialogue loop.
 * Data flow: narration/answer text → synthesizeStream → encoded audio chunks
 * → engine.play (execd decodes and plays them).
 */

export interface TTSConnector {
  /** Stream encoded audio chunks (MP3 by default, or raw 16 kHz s16le PCM)
   * as text streams in. The concrete connector's `playFormat` names the
   * encoding so `engine.play` decodes it correctly. */
  synthesizeStream(text: AsyncIterator<string>): AsyncIterator<Buffer>;
  /** Instant barge-in: drop in-flight synthesis. */
  cancel(): Promise<void>;
}
