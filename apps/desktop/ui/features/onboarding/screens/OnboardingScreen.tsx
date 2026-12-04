import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';

import '../onboarding.css';
import { showErrorToast } from '../../../components/toast.js';
import { OnboardingHeader } from '../components/OnboardingHeader.js';
import { OnboardingProgress } from '../components/OnboardingProgress.js';
import { SceneBotProvider, type SceneBot } from '../components/scenes/bot-context.js';
import { stepView } from '../components/step-view.js';
import type { OnboardingAccount } from '../model/account.js';
import { isKeyStep, type OnboardingStepId } from '../model/steps.js';
import { isOssMode } from '../../../platform/oss/oss-mode.js';
import type { PersonalBotIdentity } from '../../../platform/tauri/harness/personal-identity.js';
import { useInlineBotCreation } from '../../tasks/public.js';
import { holdMs, stepKeys, type PracticeKey } from '../model/voice-keys.js';
import { useAgentSetup } from '../runtime/useAgentSetup.js';
import { useKeyPractice } from '../runtime/useKeyPractice.js';
import { useModalDialog } from '../runtime/useModalDialog.js';
import { useOnboardingDictation } from '../runtime/useOnboardingDictation.js';
import { useOnboardingFlow } from '../runtime/useOnboardingFlow.js';
import { useOnboardingOssKeys } from '../runtime/useOnboardingOssKeys.js';
import { useOnboardingVoice } from '../runtime/useOnboardingVoice.js';
import { useVoiceKeys } from '../runtime/useVoiceKeys.js';

export interface OnboardingScreenProps {
  account: OnboardingAccount;
  /** Called once, after the ending is recorded and saved. */
  onClose: () => void;
  /** Called when the bot made on the bot step is saved, so the Console can make it the voice destination. */
  onBotCreated: (identity: PersonalBotIdentity) => void;
}

const NO_KEYS: readonly PracticeKey[] = [];

/**
 * First-run onboarding over the whole window: the step on the left, a live practice stage or
 * product preview on the right. Global OS voice shortcuts stay held until onboarding finishes.
 */
export function OnboardingScreen({ account, onClose, onBotCreated }: OnboardingScreenProps): React.JSX.Element {
  const flow = useOnboardingFlow(account.id, onClose);
  const creation = useInlineBotCreation(account.id, onBotCreated);
  const agents = useAgentSetup(flow.step === 'agents');
  const ossKeys = useOnboardingOssKeys();
  const oss = isOssMode();
  const needsGemini = oss && !ossKeys.status?.gemini.configured;
  const needsDictationKey = needsGemini && !ossKeys.status?.openrouter.configured;
  const [returnToPractice, setReturnToPractice] = useState<OnboardingStepId | null>(null);
  // Which way the person moved, so the picture enters from that side. Derived during render, not in an effect.
  const [seen, setSeen] = useState({ index: flow.index, direction: 1 });
  if (seen.index !== flow.index) setSeen({ index: flow.index, direction: flow.index > seen.index ? 1 : -1 });
  const direction = seen.direction;
  const voiceKeys = useVoiceKeys();
  const practiceKeys = useMemo(
    () => {
      if (flow.step === 'screen_practice') return stepKeys('hands_free', voiceKeys);
      return isKeyStep(flow.step) ? stepKeys(flow.step, voiceKeys) : NO_KEYS;
    },
    [flow.step, voiceKeys],
  );
  const targetPracticeKeys = useMemo(
    () => (flow.step === 'screen_practice' ? practiceKeys.slice(0, 1) : practiceKeys),
    [flow.step, practiceKeys],
  );
  const practiceHoldMs = flow.step === 'screen_practice' ? holdMs('voice') : isKeyStep(flow.step) ? holdMs(flow.step) : 0;
  const practice = useKeyPractice(targetPracticeKeys, practiceHoldMs);
  const dictation = useOnboardingDictation(flow.step === 'dictation', voiceKeys.dictationOn && !needsDictationKey, practiceKeys[0]);
  const voiceStep = flow.step === 'voice' || flow.step === 'hands_free' ? flow.step : null;
  const voice = useOnboardingVoice(voiceStep, voiceKeys.voiceOn && !needsGemini, practiceKeys);
  const [permissionsReady, setPermissionsReady] = useState(false);
  const view = stepView({
    step: flow.step,
    account,
    voiceKeys,
    practiceKeys,
    practice,
    dictation,
    voice,
    creation,
    agents,
    permissionsReady,
    onPermissionsReadyChange: setPermissionsReady,
    ossKeys,
    ossKeyPending: flow.step === 'dictation' ? needsDictationKey : needsGemini,
    expandGemini: returnToPractice !== null && returnToPractice !== 'dictation',
    ...(oss ? { onGoToKeys: () => {
      setReturnToPractice(flow.step);
      flow.goToStep('oss_keys');
    } } : {}),
  });
  // The pictures show the bot as it is being named. It is only saved when setup finishes.
  const { draft, engineId, engineName, engineModel } = creation;
  const hasDraftBot = draft.title.trim() !== '';
  const sceneBot = useMemo<SceneBot | null>(() => (hasDraftBot ? {
    name: draft.title.trim(), appearance: draft.appearance === 'default' ? 'teal' : draft.appearance,
    harnessId: engineId, harnessName: engineName, model: engineModel,
  } : null), [hasDraftBot, draft.title, draft.appearance, engineId, engineName, engineModel]);

  const dialogRef = useModalDialog();
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  // Each step moves focus to its title, so a screen reader reads the new step and Tab starts from the top.
  useEffect(() => {
    headingRef.current?.focus();
  }, [flow.step]);

  const latestErrorRef = useRef<string | null>(creation.error);
  latestErrorRef.current = creation.error;
  const prevErrorRef = useRef<string | null>(creation.error);
  useEffect(() => {
    const previous = prevErrorRef.current;
    prevErrorRef.current = creation.error;
    if (creation.error && creation.error !== previous) {
      showErrorToast(creation.error, 'onboarding:bot-save');
    }
  }, [creation.error]);

  const busySaving = creation.saving || ossKeys.saving;

  const leaveKeys = (): void => {
    if (returnToPractice === null) flow.next();
    else {
      setReturnToPractice(null);
      flow.goToStep(returnToPractice);
    }
  };

  const handleBack = (): void => {
    if (flow.step === 'oss_keys') ossKeys.clearDrafts();
    if (returnToPractice === null) flow.back();
    else leaveKeys();
  };

  const handleSkip = (): void => {
    if (busySaving) return;
    if (flow.step === 'oss_keys') {
      ossKeys.clearDrafts();
      leaveKeys();
      return;
    }
    flow.next();
  };

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (view.primary.disabled || busySaving) return;
    if (flow.step === 'oss_keys') {
      if (!ossKeys.hasDrafts) leaveKeys();
      else void ossKeys.saveDrafts().then((saved) => { if (saved) leaveKeys(); });
      return;
    }
    const skipSave = creation.created !== null || (creation.blocker === 'no_agent' && !hasDraftBot);
    if (flow.step !== 'ready' || skipSave) { flow.next(); return; }
    if (creation.blocker === 'no_agent' && hasDraftBot) {
      showErrorToast(
        'No coding agent is ready to create your bot. Set up an agent or clear the bot name.',
        'onboarding:no-agent',
      );
      return;
    }
    // Setup ends only once the bot exists; a failed save keeps the draft and surfaces a toast.
    const errorBeforeSubmit = creation.error;
    prevErrorRef.current = null;
    void creation.create().then((saved) => {
      if (saved) {
        flow.next();
        return;
      }
      if (errorBeforeSubmit !== null && latestErrorRef.current === errorBeforeSubmit) {
        prevErrorRef.current = errorBeforeSubmit;
        showErrorToast(errorBeforeSubmit, 'onboarding:bot-save');
      }
    });
  };
  return (
    <dialog
      ref={dialogRef}
      aria-modal="true"
      aria-labelledby={headingId}
      className="onboarding-dialog fixed inset-0 z-[90] m-0 size-full max-h-none max-w-none border-0 bg-background p-0 text-foreground"
    >
      <div className="flex h-full flex-col">
        <OnboardingHeader
          account={account}
          onBack={flow.index > 0 ? handleBack : undefined}
          backDisabled={busySaving}
        />
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 px-3 pb-3 min-[960px]:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
          <section className="flex min-h-0 flex-col">
            <div className="shrink-0 px-6 pb-2 pt-2.5">
              <OnboardingProgress index={flow.index} total={flow.total} />
            </div>
            <div className="quiet-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto">
              <form
                aria-busy={busySaving || undefined}
                onSubmit={submit}
                className="mx-auto my-auto flex w-full max-w-[460px] flex-col px-6 py-8"
              >
                <div key={flow.step} className="onboarding-copy">
                  <h1
                    ref={headingRef}
                    id={headingId}
                    tabIndex={-1}
                    className="type-display font-semibold tracking-tight text-foreground outline-none"
                  >
                    {view.title}
                  </h1>
                  <p className="mt-1.5 type-caption text-muted-foreground">{view.description}</p>
                  <div className="mt-5">{view.body}</div>
                </div>
                <div className="mt-6 flex items-center gap-3">
                  <button
                    type="submit"
                    disabled={view.primary.disabled}
                    className="h-7 rounded-sm bg-primary px-3.5 type-button text-primary-foreground transition-opacity duration-(--duration-fast) hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground"
                  >
                    {view.primary.label}
                  </button>
                  {view.skip !== null && (
                    <button
                      type="button"
                      disabled={busySaving}
                      onClick={handleSkip}
                      className="rounded-sm type-caption text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
                    >
                      {view.skip}
                    </button>
                  )}
                </div>
              </form>
            </div>
          </section>
          <aside
            aria-hidden={view.interactiveScene ? undefined : 'true'}
            aria-label={view.interactiveScene ? view.title : undefined}
            inert={busySaving || (!view.interactiveScene && !view.draggableScene)}
            className={`onboarding-preview min-h-0 rounded-card border border-border bg-sidebar ${
              view.interactiveScene ? 'quiet-scrollbar block overflow-y-auto' : 'hidden overflow-hidden min-[960px]:block'
            }`}
          >
            <SceneBotProvider value={sceneBot}>
              <div key={flow.step} style={{ ["--onboarding-dir" as string]: direction }} className={`onboarding-scene-in size-full ${view.interactiveScene ? '' : 'p-5'}`}>
                {view.scene}
              </div>
            </SceneBotProvider>
          </aside>
        </div>
      </div>
    </dialog>
  );
}
