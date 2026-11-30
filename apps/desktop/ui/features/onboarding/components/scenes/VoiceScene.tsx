import type { KeyStepId } from '../../model/steps.js';
import { keysLabel, type PracticeKey } from '../../model/voice-keys.js';
import type { KeyPractice } from '../../runtime/useKeyPractice.js';
import type { OnboardingDictationState } from '../../runtime/useOnboardingDictation.js';
import type { OnboardingVoiceState } from '../../runtime/useOnboardingVoice.js';
import { CallDemo } from './CallDemo.js';
import { DictationDemo } from './DictationDemo.js';
import { KeyboardScene } from './KeyboardScene.js';

export interface VoiceSceneProps {
  step: KeyStepId;
  targets: readonly PracticeKey[];
  practice: KeyPractice;
  dictation: OnboardingDictationState;
  voice: OnboardingVoiceState;
}

/**
 * The three key steps as a live practice stage: real dictation into the input box and real
 * push-to-talk / hands-free calls above a keyboard that follows the person's hands.
 */
export function VoiceScene({ step, targets, practice, dictation, voice }: VoiceSceneProps): React.JSX.Element {
  const label = keysLabel(targets);
  const keyboard = <KeyboardScene targets={targets} pressed={practice.pressed} />;
  return step === 'dictation' ? (
    <DictationDemo dictation={dictation} keyLabel={label} keyboard={keyboard} />
  ) : (
    <CallDemo voice={voice} keyLabel={label} keyboard={keyboard} />
  );
}
