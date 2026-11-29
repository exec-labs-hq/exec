import type { KeyStepId } from '../../model/steps.js';
import { keysLabel, type PracticeKey } from '../../model/voice-keys.js';
import type { KeyPractice } from '../../runtime/useKeyPractice.js';
import type { OnboardingDictationState } from '../../runtime/useOnboardingDictation.js';
import type { OnboardingVoiceState } from '../../runtime/useOnboardingVoice.js';
import { useSceneBot } from './bot-context.js';
import { CallDemo } from './CallDemo.js';
import { DictationDemo } from './DictationDemo.js';
import { HomeScene } from './HomeScene.js';
import { KeyboardScene } from './KeyboardScene.js';
import { SceneStage } from './SceneStage.js';

const DEFAULT_AGENT = { harnessId: 'antigravity_cli', harnessName: 'Antigravity' };

export interface VoiceSceneProps {
  /** Absent on the permissions step, which shows the keys with no call. */
  step?: KeyStepId;
  targets: readonly PracticeKey[];
  practice: KeyPractice;
  dictation?: OnboardingDictationState;
  voice?: OnboardingVoiceState;
}

/**
 * The three key steps as a live practice stage: real dictation into the input box and real
 * push-to-talk / hands-free calls above a keyboard that follows the person's hands.
 */
export function VoiceScene({ step, targets, practice, dictation, voice }: VoiceSceneProps): React.JSX.Element {
  const bot = useSceneBot();
  const agent = bot?.harnessId ? { harnessId: bot.harnessId, harnessName: bot.harnessName ?? bot.harnessId } : DEFAULT_AGENT;
  if (step === undefined || !dictation || !voice) {
    return (
      <div className="flex size-full flex-col items-center justify-center gap-5">
        <div className="aspect-[980/620] w-full max-w-[680px]">
          <SceneStage><HomeScene /></SceneStage>
        </div>
        <KeyboardScene targets={targets} pressed={practice.pressed} />
      </div>
    );
  }
  const label = keysLabel(targets);
  return (
    <div className="flex size-full flex-col items-center gap-4">
      <div className="flex min-h-0 w-full flex-1 items-center justify-center">
        <div key={step} className="w-full max-w-[540px] px-2">
          {step === 'dictation' ? (
            <DictationDemo dictation={dictation} keyLabel={label} />
          ) : (
            <CallDemo
              voice={voice}
              handsFree={step === 'hands_free'}
              keyLabel={label}
              botName={bot?.name ?? 'your bot'}
              agent={agent}
            />
          )}
        </div>
      </div>
      <KeyboardScene targets={targets} pressed={practice.pressed} />
    </div>
  );
}
