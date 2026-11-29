import { ThreadAssistantMessage, TranscriptItem } from '../../../conversations/transcript/scenes-public.js';
import { VoiceCallPill } from '../../../voice/docks-public.js';
import { isOnboardingVoiceLive, type OnboardingVoiceState } from '../../runtime/useOnboardingVoice.js';
import { userMessage } from './ledger.js';
import { SceneComposer } from './SceneComposer.js';

export interface CallDemoProps {
  voice: OnboardingVoiceState;
  handsFree: boolean;
  keyLabel: string;
  botName: string;
  agent: { harnessId: string; harnessName: string };
}

/**
 * Live voice practice: streams the person's real spoken words into the input box, commits each
 * turn to the conversation, and shows Exec's spoken reply alongside the live call dock.
 */
export function CallDemo({ voice, handsFree, keyLabel, botName, agent }: CallDemoProps): React.JSX.Element {
  const live = isOnboardingVoiceLive(voice.sessionState);
  const capturing = voice.sessionState === 'ptt_capture' || voice.sessionState === 'listening' || voice.sessionState === 'handsfree_locked';
  const waitingForReply = (voice.sessionState === 'thinking' || voice.sessionState === 'speaking') && voice.replyText === '';

  return (
    <div className="flex w-full flex-col items-center gap-3">
      <p className="type-hint normal-case tracking-normal text-muted-foreground">Your conversation with {botName}</p>
      <div className="flex w-full flex-col overflow-hidden rounded-card border border-border bg-card">
        <div className="quiet-scrollbar flex min-h-[124px] max-h-[180px] flex-col justify-end gap-3 overflow-y-auto p-4">
          {voice.userText !== '' ? (
            <TranscriptItem item={userMessage('onboarding-spoken', voice.userText)} />
          ) : voice.draftText === '' ? (
            <p className="m-auto type-hint normal-case tracking-normal text-muted-foreground">
              {capturing ? 'Listening - say something like "Hey, hello"' : 'Say something like "Hey, hello"'}
            </p>
          ) : null}
          {voice.replyText !== '' ? (
            <ThreadAssistantMessage content={voice.replyText} />
          ) : waitingForReply ? (
            <p className="type-hint normal-case tracking-normal text-muted-foreground">Replying...</p>
          ) : null}
        </div>
        <div className="border-t border-border p-2">
          <SceneComposer
            text={voice.draftText}
            active={capturing}
            showActions={false}
            ariaLabel="Spoken input"
            placeholder='Say something like "Hey, hello"'
            layout="docked"
          />
        </div>
      </div>
      {live ? (
        <div className="w-[234px] [&>.voice-call-pill]:w-full">
          <VoiceCallPill
            state={voice.sessionState}
            muted={voice.muted}
            destinationLabel={botName}
            agent={agent}
            talk={{ handsFree: handsFree && voice.handsFreeLocked, unheard: voice.unheard }}
            onMuteChange={voice.toggleMute}
            onEnd={voice.endCall}
          />
        </div>
      ) : (
        <div
          data-testid="onboarding-idle-pill"
          className="inline-flex h-9 w-fit max-w-full items-center justify-center rounded-dock border border-border bg-floating-panel px-4 text-center shadow-floating"
        >
          <span className="truncate whitespace-nowrap type-hint normal-case tracking-normal text-muted-foreground">
            {`Hold ${keyLabel} and speak`}
          </span>
        </div>
      )}
    </div>
  );
}
