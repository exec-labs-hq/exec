import type { ReactNode } from 'react';

import { ThreadAssistantMessage, TranscriptItem } from '../../../conversations/transcript/scenes-public.js';
import type { OnboardingVoiceState } from '../../runtime/useOnboardingVoice.js';
import { userMessage } from './ledger.js';
import { PracticeBrowser } from './PracticeBrowser.js';
import { PracticeCallBell } from './PracticeCallBell.js';
import { SceneComposer } from './SceneComposer.js';

export interface CallDemoProps {
  voice: OnboardingVoiceState;
  keyLabel: string;
  keyboard?: ReactNode;
}

/**
 * Live voice practice: streams the person's real spoken words into the input box, commits each
 * turn to the conversation, and shows Exec's spoken reply alongside the live call dock.
 */
export function CallDemo({ voice, keyLabel, keyboard }: CallDemoProps): React.JSX.Element {
  const capturing = voice.sessionState === 'ptt_arming' || voice.sessionState === 'ptt_capture' || voice.sessionState === 'listening' || voice.sessionState === 'handsfree_locked';
  const waitingForReply = (voice.sessionState === 'thinking' || voice.sessionState === 'speaking') && voice.replyText === '';
  return (
    <PracticeBrowser title="Browser" path="release" keyboard={keyboard} bell={<PracticeCallBell voice={voice} keyLabel={keyLabel} />}>
      <div className="mx-auto flex w-full max-w-[460px] flex-col px-5 pt-6 pb-8">
        <h2 className="type-display font-semibold tracking-tight text-foreground">Release checklist</h2>
        <p className="mt-1 type-caption text-muted-foreground">Review what’s ready before you ship.</p>
        <div
          aria-live="polite"
          className="quiet-scrollbar mt-3 flex min-h-19 max-h-35 flex-col gap-2 overflow-y-auto border-t border-border py-3"
        >
          {voice.userText !== '' ? (
            <TranscriptItem item={userMessage('onboarding-spoken', voice.userText)} />
          ) : voice.draftText === '' ? (
            <p className="type-caption text-muted-foreground">
              {capturing ? 'Listening - say something like "Hey, hello"' : 'Say something like "Hey, hello"'}
            </p>
          ) : null}
          {voice.replyText !== '' ? (
            <ThreadAssistantMessage content={voice.replyText} />
          ) : waitingForReply ? (
            <p className="type-hint normal-case tracking-normal text-muted-foreground">Replying...</p>
          ) : null}
        </div>
        <div>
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
    </PracticeBrowser>
  );
}
