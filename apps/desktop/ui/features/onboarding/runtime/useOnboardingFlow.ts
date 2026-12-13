import { useCallback, useEffect, useRef, useState } from 'react';

import { createLogger } from '../../../platform/logging/index.js';
import { metrics } from '../../../platform/metrics/index.js';
import { isOssMode } from '../../../platform/oss/oss-mode.js';
import { onboardingStateMarkDone } from '../../../platform/tauri/onboarding-state.js';
import { browserStorage, rememberOnboardingFinished } from '../model/onboarding-storage.js';
import { onboardingStepsForMode, type OnboardingStepId } from '../model/steps.js';

const log = createLogger('onboarding');

export interface OnboardingFlow {
  step: OnboardingStepId;
  index: number;
  total: number;
  next: () => void;
  back: () => void;
  /** Jumps straight to a step of this mode's list. An unknown step is ignored. */
  goToStep: (target: OnboardingStepId) => void;
}

/**
 * Walks the steps and ends onboarding exactly once when finished.
 *
 * Ending saves the per-account flag before closing. A flag that cannot be saved is logged and the
 * person still gets into the app: onboarding returns next launch, which beats trapping them now.
 */
export function useOnboardingFlow(accountId: string, onClose: () => void): OnboardingFlow {
  const steps = onboardingStepsForMode(isOssMode());
  const [index, setIndex] = useState(0);
  const ended = useRef(false);
  const step = steps[index] ?? 'ready';

  useEffect(() => {
    log.info('onboarding shown');
  }, []);

  const end = useCallback((outcome: 'finished') => {
    if (ended.current) return;
    ended.current = true;
    // Onboarding can only finish from its last step, which is `ready` in every mode.
    metrics.inc('exec_ui_onboarding_ended_total', { outcome, step: 'ready' });
    if (!rememberOnboardingFinished(browserStorage(), accountId)) {
      log.warn('onboarding completion could not be saved');
    }
    void onboardingStateMarkDone(accountId).catch(() => {
      log.warn('onboarding completion could not be saved');
    });
    log.info('onboarding ended', { outcome, step });
    onClose();
  }, [accountId, onClose, step]);

  const next = useCallback(() => {
    if (index >= steps.length - 1) end('finished');
    else setIndex(index + 1);
  }, [end, index, steps.length]);

  const back = useCallback(() => setIndex((current) => Math.max(0, current - 1)), []);

  const goToStep = useCallback((target: OnboardingStepId) => {
    const found = steps.indexOf(target);
    if (found >= 0) setIndex(found);
  }, [steps]);

  return { step, index, total: steps.length, next, back, goToStep };
}
