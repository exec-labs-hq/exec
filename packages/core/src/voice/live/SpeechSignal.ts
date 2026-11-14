/**
 * Tells the API when the person starts and stops speaking, as the client's voice detector hears it.
 *
 * Why: only the client can tell voice from room noise while a hands-free microphone streams
 * continuously, so this is how the API learns the person has the floor before any word is
 * transcribed (see `gemini_userturn.go`). It says each change once, and nothing it never claimed.
 * An API that predates the signal refuses the frame; that is a missing optional capability, so it is
 * not sent again and the refusal is not an error.
 */

import { speechFrame } from './protocol.js';

export class SpeechSignal {
  /** What the API was last told; `null` when it has been told nothing. */
  private told: boolean | null = null;
  private supported = true;

  constructor(private readonly send: (frame: string) => void) {}

  set(speaking: boolean): void {
    if (!this.supported || this.told === speaking) return;
    if (this.told === null && !speaking) return; // nothing was claimed, so there is nothing to end
    this.told = speaking;
    this.send(speechFrame(speaking));
  }

  /** The API refused a frame as unsupported. True when that was this signal, which stops being sent. */
  refused(code: string): boolean {
    if (code !== 'unsupported_event' || this.told === null) return false;
    this.supported = false;
    return true;
  }
}
