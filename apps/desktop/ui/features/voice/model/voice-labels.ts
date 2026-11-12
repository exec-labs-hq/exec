/**
 * What the buttons and the call say, in the name of the voice in use.
 *
 * Why: the person picks a voice in Settings and the voice answers to that name on the call, so every
 * place that names it must follow the choice rather than say a fixed name. One function builds every
 * line so no surface can drift. Pure data in and out.
 */
export interface VoiceLabels {
  /** The action that starts a call. */
  talk: string;
  /** The action that ends the live one. */
  end: string;
  /** The accessible name of the call itself. */
  call: string;
}

export function voiceLabels(name: string): VoiceLabels {
  return { talk: `Talk to ${name}`, end: `End ${name} call`, call: `${name}. Voice call.` };
}
