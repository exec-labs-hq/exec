import { useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';

import { CheckGlyph, KeyboardGlyph } from '../../../components/icons/index.js';
import type { OnboardingRefusalReason } from '../../../platform/tauri/onboarding-voice.js';
import { SettingsButton, ShortcutKeys, usePermissionGrants } from '../../settings/public.js';
import type { KeyStepId } from '../model/steps.js';
import { keysLabel, type PracticeKey } from '../model/voice-keys.js';

export type KeyPracticePhase =
  | 'idle'
  | 'listening'
  | 'transcribing'
  | 'thinking'
  | 'speaking'
  | 'locked'
  | 'empty'
  | 'ended';

export interface KeyPracticeBodyProps {
  step: KeyStepId;
  keys: readonly PracticeKey[];
  done: boolean;
  /** False when the feature is switched off in Settings, so the keys would do nothing. */
  available: boolean;
  phase?: KeyPracticePhase;
  refusal?: OnboardingRefusalReason | null;
  /** True in OSS mode when the current feature has no provider key. */
  ossKeyPending?: boolean;
  /** Jumps back to the step where API keys are entered. Offered for as long as the key is missing. */
  onGoToKeys?: (() => void) | undefined;
}

function guidance(step: KeyStepId, keys: readonly PracticeKey[], phase: KeyPracticePhase, completed: boolean): string {
  const label = keysLabel(keys);
  if (step === 'dictation') {
    if (phase === 'listening') return 'Listening - say something like "Hey, hello", then let go.';
    if (phase === 'transcribing') return 'Putting your words into the box...';
    if (phase === 'empty') return `Didn't catch any words. Hold ${label}, say "Hey, hello", and let go.`;
    if (completed) return 'Your words landed in the box. Once setup ends, dictation types into any app.';
    return `Hold ${label}, say something like "Hey, hello", and let go.`;
  }
  if (step === 'voice') {
    if (phase === 'listening') return 'Listening - say something like "Hey, hello", then let go to send.';
    if (phase === 'thinking' || phase === 'speaking') return 'Exec heard you - listen for the reply.';
    if (completed) return 'That is how you talk to your bot, from any app.';
    return `Hold ${label}, say something like "Hey, hello", and let go.`;
  }
  if (phase === 'ended' && completed) return 'Hands-free works. Press Escape anytime to end a call.';
  if (completed) return 'Exec heard you hands-free. Keep talking, or press Escape to end the call.';
  if (phase === 'locked' || phase === 'listening') return 'Hands-free is on - say something like "Hey, hello" with no keys held.';
  if (phase === 'thinking' || phase === 'speaking') return 'Exec heard you - listen for the reply, or press Escape to end.';
  return `Hold ${keys[0]?.name ?? 'the talk key'} + ${keys[1]?.name ?? 'command'}, then say something like "Hey, hello".`;
}

const OFF: Readonly<Record<KeyStepId, string>> = {
  dictation: 'Dictation is off. Turn it on in Settings, under Voice.',
  voice: 'Voice is off. Turn it on in Settings, under Voice.',
  hands_free: 'Voice is off. Turn it on in Settings, under Voice.',
};

function keySetupHint(step: KeyStepId, done: boolean): string {
  const practice = done ? 'Shortcut practiced.' : 'Try holding the key to feel the shortcut.';
  const setup = step === 'dictation'
    ? 'Add an OpenRouter or Gemini API key to use dictation.'
    : 'Add a Gemini API key to use live voice.';
  return `${practice} ${setup}`;
}

/** The keys for a step, live voice guidance, and an inline Microphone grant action when needed. */
export function KeyPracticeBody({
  step,
  keys,
  done,
  available,
  phase = 'idle',
  refusal = null,
  ossKeyPending = false,
  onGoToKeys,
}: KeyPracticeBodyProps): React.JSX.Element {
  const grants = usePermissionGrants();
  const micState = grants.permissions?.platform === 'macos' ? grants.permissions.microphone : 'granted';
  const [prevMicState, setPrevMicState] = useState(micState);
  const [clearedRefusal, setClearedRefusal] = useState(false);
  if (refusal !== 'microphone_permission' && clearedRefusal) setClearedRefusal(false);
  if (prevMicState !== micState) {
    setPrevMicState(micState);
    if (micState === 'granted' && refusal === 'microphone_permission') setClearedRefusal(true);
  }
  const activeMicRefusal = refusal === 'microphone_permission' && !clearedRefusal;
  const needsMic = !ossKeyPending && available && (micState === 'not_granted' || micState === 'unknown' || activeMicRefusal);
  const completed = ossKeyPending ? done : (available && !needsMic && done);
  const showCheck = ossKeyPending
    ? done
    : (completed && (step === 'hands_free' || (phase !== 'listening' && phase !== 'transcribing')));

  const line = ossKeyPending
    ? keySetupHint(step, done)
    : !available
      ? OFF[step]
      : needsMic
        ? 'Microphone access is off. Allow Microphone to try speaking here, or continue setup.'
        : refusal === 'unavailable'
          ? 'Voice is still getting ready. Try holding the key again in a moment, or continue setup.'
          : guidance(step, keys, phase, completed);
  return (
    <div className="flex flex-col gap-3">
      <ShortcutKeys keys={keys.map(({ symbol, name }) => ({ symbol, name }))} />
      <p
        role="status"
        aria-live="polite"
        className={`flex items-start gap-2 type-caption ${showCheck ? 'text-foreground' : 'text-muted-foreground'}`}
      >
        <span className={`mt-0.5 flex shrink-0 ${showCheck ? 'text-success' : ''}`}>
          <Icon icon={showCheck ? CheckGlyph : KeyboardGlyph} size="xsm" color="inherit" />
        </span>
        <span>{line}</span>
      </p>
      {ossKeyPending && onGoToKeys && (
        <div>
          <SettingsButton label={step === 'dictation' ? 'Set up dictation' : 'Add Gemini key'} onClick={onGoToKeys} />
        </div>
      )}
      {needsMic && (
        <div>
          <SettingsButton
            label="Allow Microphone"
            busy={grants.settingUp === 'microphone'}
            busyLabel="Opening..."
            onClick={() => void grants.setup('microphone')}
          />
        </div>
      )}
    </div>
  );
}
