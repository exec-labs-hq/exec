export type VoiceAdmission =
  | { kind?: 'chat'; sessionId: string; submit: () => Promise<void> }
  | { kind: 'terminal'; sessionId: null; message: string; submit: () => Promise<void> };

/** A refusal whose message is safe and plain enough to be read aloud. */
export class VoiceRefusal extends Error {
  constructor(spoken: string) {
    super(spoken);
    this.name = 'VoiceRefusal';
  }
}
