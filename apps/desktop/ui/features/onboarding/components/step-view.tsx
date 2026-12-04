import type { ReactNode } from 'react';
import { cardFor, phaseForKeyStep, primaryFor, readyNote, skipFor, type PrimaryAction } from '../model/step-actions.js';

import { welcomeTitle } from '../model/account.js';
import type { OnboardingAccount } from '../model/account.js';
import { isKeyStep, STEP_COPY, type OnboardingStepId } from '../model/steps.js';
import type { PracticeKey, VoiceKeys } from '../model/voice-keys.js';
import type { KeyPractice } from '../runtime/useKeyPractice.js';
import type { AgentSetup } from '../runtime/useAgentSetup.js';
import { ShortcutKeys } from '../../settings/public.js';
import { AgentsStepBody } from './AgentsStepBody.js';
import type { OnboardingDictationState } from '../runtime/useOnboardingDictation.js';
import type { OnboardingVoiceState } from '../runtime/useOnboardingVoice.js';
import { BotStepBody, type BotCreation } from './BotStepBody.js';
import { KeyPracticeBody } from './KeyPracticeBody.js';
import type { OnboardingOssKeysState } from '../runtime/useOnboardingOssKeys.js';
import { OssKeysStepBody } from './OssKeysStepBody.js';
import { PermissionsBody } from './PermissionsBody.js';
import { ReadyBody } from './ReadyBody.js';
import { AgentSetupScene } from './scenes/AgentSetupScene.js';
import { CanvasScene } from './scenes/CanvasScene.js';
import { HomeScene } from './scenes/HomeScene.js';
import { IdentityScene } from './scenes/IdentityScene.js';
import { OssKeysScene } from './scenes/OssKeysScene.js';
import { PermissionsScene } from './scenes/PermissionsScene.js';
import { PlansScene } from './scenes/PlansScene.js';
import { ProjectScene } from './scenes/ProjectScene.js';
import { SceneStage } from './scenes/SceneStage.js';
import { ScreenPracticeScene } from './scenes/ScreenPracticeScene.js';
import { VideoScene } from './scenes/VideoScene.js';
import { VoiceScene } from './scenes/VoiceScene.js';
import { StepPoints } from './StepPoints.js';

export type { PrimaryAction };

export interface StepView {
  title: string;
  description: string;
  body: ReactNode;
  scene: ReactNode;
  primary: PrimaryAction;
  /** True when the right-hand stage contains live controls or an editable practice field. */
  interactiveScene?: boolean;
  /** True when the right-hand stage accepts pointer dragging (the lanyard ID card). */
  draggableScene?: boolean;
  /**
   * The words for a way past a required step, or null when there is none. Offered only where a
   * required step could otherwise be a dead end: no agent to run a bot, or an install that keeps failing.
   */
  skip: string | null;
}

export interface StepViewInput {
  step: OnboardingStepId;
  account: OnboardingAccount;
  voiceKeys: VoiceKeys;
  /** The keys the current step asks for; empty outside the key steps. */
  practiceKeys: readonly PracticeKey[];
  practice: KeyPractice;
  dictation: OnboardingDictationState;
  voice: OnboardingVoiceState;
  creation: BotCreation;
  agents: AgentSetup;
  permissionsReady: boolean;
  onPermissionsReadyChange: (ready: boolean) => void;
  ossKeys?: OnboardingOssKeysState;
  ossKeyPending?: boolean;
  expandGemini?: boolean;
  /** Jumps to the API keys step; set only in Open-Source Mode. */
  onGoToKeys?: () => void;
}

const staged = (scene: ReactNode): ReactNode => <SceneStage>{scene}</SceneStage>;

const SCENES = {
  welcome: <SceneStage width={800} height={700}><HomeScene /></SceneStage>,
  projects: staged(<ProjectScene />),
  canvas: staged(<CanvasScene />),
  video: staged(<VideoScene />),
  plans: staged(<PlansScene />),
} as const;

/** Everything one step shows: its words, its body on the left, and its picture on the right. */
export function stepView({
  step,
  account,
  voiceKeys,
  practiceKeys,
  practice,
  dictation,
  voice,
  creation,
  agents,
  permissionsReady,
  onPermissionsReadyChange,
  ossKeys,
  ossKeyPending = false,
  expandGemini = false,
  onGoToKeys,
}: StepViewInput): StepView {
  const copy = STEP_COPY[step];
  const base = {
    title: step === 'welcome' ? welcomeTitle(copy.title, account.firstName) : copy.title,
    description: copy.description,
    primary: primaryFor(step, creation, agents, ossKeys),
    skip: skipFor(step, creation, agents, ossKeys),
  };
  if (isKeyStep(step)) {
    const settingOn = step === 'dictation' ? voiceKeys.dictationOn : voiceKeys.voiceOn;
    const keyPending = settingOn && ossKeyPending;
    const done = keyPending ? practice.done : (step === 'dictation' ? dictation.dictated : voice.completed);
    const refusal = step === 'dictation' ? dictation.refusal : voice.refusal;
    const phase = phaseForKeyStep(step, dictation, voice);
    return {
      ...base,
      interactiveScene: true,
      body: (
        <KeyPracticeBody
          step={step}
          keys={practiceKeys}
          done={done}
          available={settingOn && !keyPending}
          ossKeyPending={keyPending}
          onGoToKeys={onGoToKeys}
          phase={phase}
          refusal={refusal}
        />
      ),
      scene: <VoiceScene step={step} targets={practiceKeys} practice={practice} dictation={dictation} voice={voice} />,
    };
  }
  if (step === 'permissions') {
    return {
      ...base,
      primary: { ...base.primary, disabled: !permissionsReady },
      interactiveScene: true,
      body: <PermissionsBody onReadyChange={onPermissionsReadyChange} />,
      scene: <PermissionsScene />,
    };
  }
  if (step === 'agents') {
    return { ...base, interactiveScene: true, body: <AgentsStepBody setup={agents} />, scene: <AgentSetupScene /> };
  }
  if (step === 'screen_practice') {
    const keyPending = voiceKeys.voiceOn && ossKeyPending;
    return {
      ...base,
      body: keyPending ? (
        <KeyPracticeBody
          step="voice"
          keys={practiceKeys.slice(0, 1)}
          done={practice.done}
          available={false}
          ossKeyPending
          onGoToKeys={onGoToKeys}
        />
      ) : (
        <ShortcutKeys keys={practiceKeys.slice(0, 1)} />
      ),
      interactiveScene: true,
      scene: (
        <ScreenPracticeScene
          available={voiceKeys.voiceOn}
          ossKeyPending={keyPending}
          keys={practiceKeys}
          pressed={practice.pressed}
          screenTool={voiceKeys.screenTool}
        />
      ),
    };
  }
  if (step === 'oss_keys') {
    return {
      ...base,
      body: ossKeys ? <OssKeysStepBody ossKeys={ossKeys} expandGemini={expandGemini} /> : null,
      scene: (
        <OssKeysScene
          geminiConfigured={Boolean(ossKeys?.status?.gemini.configured)}
          openrouterConfigured={Boolean(ossKeys?.status?.openrouter.configured)}
          geminiDrafted={Boolean(ossKeys?.geminiDraft.trim())}
          openrouterDrafted={Boolean(ossKeys?.openrouterDraft.trim())}
          focusedProvider={ossKeys?.focusedProvider ?? null}
        />
      ),
    };
  }
  if (step === 'bot') return { ...base, draggableScene: true, body: <BotStepBody creation={creation} />, scene: <IdentityScene identity={cardFor(step, account, creation)} /> };
  if (step === 'ready') return { ...base, draggableScene: true, body: <ReadyBody error={creation.error} note={readyNote(creation)} />, scene: <IdentityScene identity={cardFor(step, account, creation)} /> };
  return { ...base, body: <StepPoints step={step} points={copy.points} />, scene: SCENES[step] };
}
