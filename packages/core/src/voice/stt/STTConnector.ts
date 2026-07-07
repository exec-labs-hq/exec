/**
 * Voice connector interfaces (PRD §6.4) — our wrapper, no framework.
 *
 * One adapter per provider; interface identical so providers swap freely (the
 * benchmark holds the voice layer constant, demos swap in premium providers).
 */

export interface Transcript {
  text: string;
  isFinal: boolean;
  confidence: number;
}

export interface STTConnector {
  /** Transcribe one utterance worth of PCM frames; yields partial + final. */
  transcribeStream(pcm: AsyncIterator<Buffer>): AsyncIterator<Transcript>;
}
