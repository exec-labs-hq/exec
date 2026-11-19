/** Shared capability labels. Sound presets and destination names never change these actions. */
export interface VoiceLabels {
  readonly talk: string;
  readonly end: string;
  readonly call: string;
}

export const VOICE_LABELS: VoiceLabels = {
  talk: 'Start voice',
  end: 'End call',
  call: 'Voice call.',
};
