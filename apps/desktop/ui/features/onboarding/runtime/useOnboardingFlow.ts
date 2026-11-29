import { useCallback, useEffect, useRef, useState } from 'react';

import { createLogger } from '../../../platform/logging/index.js';
import { metrics } from '../../../platform/metrics/index.js';
import { browserStorage, rememberOnboardingFinished } from '../model/onboarding-storage.js';
import { ONBOARDING_STEPS, type OnboardingStepId } from '../model/steps.js';

const log = createLogger('onboarding');

export interface OnboardingFlow {
  step: OnboardingStepId;
  index: number;
  total: number;
  next: () => void;
  back: () => void;
}

/**
 * Walks the steps and ends onboarding exactly once when finished.
 *
 * Ending saves the per-account flag before closing. A flag that cannot be saved is logged and the
 * person still gets into the app: onboarding returns next launch, which beats trapping them now.
 */
export function useOnboardingFlow(accountId: string, onClose: () => void): OnboardingFlow {
  const [index, setIndex] = useState(0);
  const ended = useRef(false);
  const step = ONBOARDING_STEPS[index] ?? 'ready';

  useEffect(() => {
    log.info('onboarding shown');
  }, []);

  const end = useCallback((outcome: 'finished') => {
    if (ended.current) return;
    ended.current = true;
    metrics.inc('exec_ui_onboarding_ended_total', { outcome, step });
    if (!rememberOnboardingFinished(browserStorage(), accountId)) {
      log.warn('onboarding completion could not be saved');
    }
    log.info('onboarding ended', { outcome, step });
    onClose();
  }, [accountId, onClose, step]);

  const next = useCallback(() => {
    if (index >= ONBOARDING_STEPS.length - 1) end('finished');
    else setIndex(index + 1);
  }, [end, index]);

  const back = useCallback(() => setIndex((current) => Math.max(0, current - 1)), []);

  return { step, index, total: ONBOARDING_STEPS.length, next, back };
}
