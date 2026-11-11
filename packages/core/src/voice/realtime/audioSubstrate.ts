/**
 * The audio-engine boundary used by realtime voice runtimes.
 *
 * It deliberately contains only device I/O concerns. Coding task dispatch,
 * tool execution, and harness selection belong above this boundary.
 */
export interface AudioSubstrate {
  /** Echo-cancelled, VAD-gated microphone frames. */
  onFrame(cb: (pcm: Buffer) => void): () => void;
  /** The user began speaking, so any currently playing response should stop. */
  onSpeechStart(cb: () => void): () => void;
  /** The user stopped speaking. Optional: a substrate without it only reports starts. */
  onSpeechEnd?(cb: () => void): () => void;
  /** Play provider PCM through the local audio engine. */
  play(pcm: Buffer): void;
  /** Drop queued and currently playing output immediately. */
  flush(): void;
}
