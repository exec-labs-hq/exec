import { isOssMode } from '../../../platform/oss/oss-mode.js';
import type { OnboardingAccount } from './account.js';
import type { OnboardingStepId } from './steps.js';
import type { BotCreation } from '../components/BotStepBody.js';
import type { KeyPracticePhase } from '../components/KeyPracticeBody.js';
import type { CardIdentity } from '../components/scenes/IdentityScene.js';
import type { AgentSetup } from '../runtime/useAgentSetup.js';
import type { OnboardingDictationState } from '../runtime/useOnboardingDictation.js';
import type { OnboardingOssKeysState } from '../runtime/useOnboardingOssKeys.js';
import type { OnboardingVoiceState } from '../runtime/useOnboardingVoice.js';

export interface PrimaryAction { label: string; disabled: boolean }

export function cardFor(step: OnboardingStepId, account: OnboardingAccount, creation: BotCreation): CardIdentity {
  const { draft } = creation;
  if (step === 'bot' || (step === 'ready' && draft.title.trim() !== '')) {
    return {
      name: draft.title.trim() || 'Your bot', line: draft.description.trim() || 'Personal bot',
      appearance: draft.appearance === 'default' ? 'teal' : draft.appearance, seed: 'new-bot',
      owner: account.displayName, engine: creation.engineName,
    };
  }
  return { name: account.displayName, line: isOssMode() ? 'Open-source mode' : 'Exec member', appearance: 'slate', seed: account.id, owner: account.displayName, engine: null };
}

function finishFor(creation: BotCreation): PrimaryAction {
  if (creation.saving) return { label: 'Creating your bot...', disabled: true };
  const unsavable = creation.blocker !== null && creation.blocker !== 'no_agent';
  return { label: 'Start using Exec', disabled: unsavable && !creation.created };
}

export function primaryFor(step: OnboardingStepId, creation: BotCreation, agents: AgentSetup, ossKeys?: OnboardingOssKeysState): PrimaryAction {
  if (step === 'welcome') return { label: 'Get started', disabled: false };
  if (step === 'ready') return finishFor(creation);
  if (step === 'agents') return { label: 'Continue', disabled: !agents.loaded || !agents.satisfied };
  if (step === 'bot') return { label: 'Continue', disabled: creation.blocker !== null };
  if (step === 'oss_keys') {
    if (ossKeys?.hasDrafts) {
      return { label: ossKeys.saving ? 'Saving keys...' : 'Save & continue', disabled: ossKeys.saving };
    }
    const hasKey = ossKeys?.status?.openrouter.configured || ossKeys?.status?.gemini.configured;
    return { label: hasKey || ossKeys?.loading ? 'Continue' : 'Continue without keys', disabled: Boolean(ossKeys?.saving) };
  }
  return { label: 'Continue', disabled: false };
}

export function skipFor(step: OnboardingStepId, creation: BotCreation, agents: AgentSetup, ossKeys?: OnboardingOssKeysState): string | null {
  if (step === 'oss_keys') return ossKeys?.hasDrafts ? 'Skip for now' : null;
  if (step === 'agents' && agents.loaded && !agents.satisfied) {
    return agents.failed ? 'Continue anyway' : 'Skip for now';
  }
  if (step === 'bot' && creation.blocker === 'no_agent') return 'Continue without a bot';
  if (step === 'ready' && !creation.created && !creation.saving) {
    const hasDraftBot = creation.draft.title.trim() !== '';
    if (creation.blocker === 'no_agent' && hasDraftBot) return 'Finish without saving bot';
    if (creation.blocker === 'invalid' && !hasDraftBot) return 'Continue without a bot';
  }
  return null;
}

export function readyNote(creation: BotCreation): string | null {
  if (creation.created || creation.saving) return null;
  const hasDraftBot = creation.draft.title.trim() !== '';
  if (creation.blocker === 'no_agent' && hasDraftBot) {
    return 'No coding agent is ready right now. Go back to set one up, or finish without saving this bot.';
  }
  if (creation.blocker === 'invalid' && !hasDraftBot) {
    return 'A coding agent is ready now. Go back to Name your bot to create one, or continue without a bot.';
  }
  return null;
}

export function phaseForKeyStep(step: 'dictation' | 'voice' | 'hands_free', dictation: OnboardingDictationState, voice: OnboardingVoiceState): KeyPracticePhase {
  if (step === 'dictation') {
    if (dictation.pill === 'listening' || dictation.pill === 'warning') return 'listening';
    if (dictation.pill === 'transcribing') return 'transcribing';
    if (dictation.emptyTake) return 'empty';
    return 'idle';
  }
  if (step === 'hands_free' && voice.endedAfterSpeech && voice.sessionState === 'idle') return 'ended';
  if (voice.sessionState === 'thinking') return 'thinking';
  if (voice.sessionState === 'speaking') return 'speaking';
  if (voice.sessionState === 'handsfree_locked' || voice.handsFreeLocked) return 'locked';
  if (voice.sessionState === 'ptt_capture' || voice.sessionState === 'ptt_arming' || voice.sessionState === 'listening') return 'listening';
  return 'idle';
}
