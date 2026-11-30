import { modelEffortLabel, useModelEffort } from '../../../conversations/model-effort-public.js';
import { VoiceCallPill } from '../../../voice/docks-public.js';
import { isOnboardingVoiceLive, type OnboardingVoiceState } from '../../runtime/useOnboardingVoice.js';
import { useSceneBot } from './bot-context.js';
import { PracticeShortcut } from './PracticeBrowser.js';

/** The live companion card with the draft bot's appearance and read-only setup effort. */
export function PracticeCallBell({ voice, keyLabel }: {
  voice: OnboardingVoiceState;
  keyLabel: string;
}): React.JSX.Element {
  const bot = useSceneBot();
  const model = bot?.model ?? null;
  const { efforts, effort } = useModelEffort(model);
  if (!isOnboardingVoiceLive(voice.sessionState)) return <PracticeShortcut keyLabel={keyLabel} />;
  const agent = bot?.harnessId ? { harnessId: bot.harnessId, harnessName: bot.harnessName ?? bot.harnessId } : null;
  return (
    <div className="w-58.5 max-w-full">
      <VoiceCallPill
        state={voice.sessionState}
        muted={voice.muted}
        destinationLabel={bot?.name ?? 'Exec'}
        destinationChoice={bot ? { id: 'onboarding', kind: 'bot', name: bot.name, appearance: bot.appearance } : null}
        agent={agent}
        modelEffort={{
          modelName: model?.displayName || model?.id || null,
          efforts,
          effort,
          effortLabel: effort ? modelEffortLabel(effort) : null,
        }}
        talk={{ handsFree: voice.handsFreeLocked, unheard: voice.unheard }}
        onMuteChange={voice.toggleMute}
        onEnd={voice.endCall}
      />
    </div>
  );
}
