import { useEffect } from 'react';

import { clearViewState } from '../model/state-store.js';
import { lessonVoice } from './lesson-voice.js';

/**
 * Clears session-scoped intelligent-ui view state and lesson conductors whenever
 * the signed-in account changes or signs out.
 */
export function useIntelligentUiAccountScope(accountKey: string): void {
  useEffect(() => () => {
    clearViewState();
    lessonVoice.reset();
  }, [accountKey]);
}
