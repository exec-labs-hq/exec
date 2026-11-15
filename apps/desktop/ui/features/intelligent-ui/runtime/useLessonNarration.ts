import { useEffect, useMemo, useSyncExternalStore } from 'react';

import type { ConductorState } from './lesson-conductor.js';
import { lessonVoice } from './lesson-voice.js';

const NO_NARRATION: ConductorState = { current: -1, total: 0, audible: false, stopped: true };
const NEVER = (): (() => void) => () => undefined;

export interface Narration {
  state: ConductorState;
  stop: () => void;
}

/**
 * The narration of one lesson, or null when the lesson is not to be spoken. The lesson's finished
 * sentences are handed on as they appear, and the scene being heard is reported back.
 */
export function useLessonNarration(
  key: string | null,
  conversationId: string | null,
  sentences: readonly string[],
  closed: boolean,
): Narration | null {
  const conductor = useMemo(() => (key === null ? null : lessonVoice.conductorFor(key, conversationId)), [key, conversationId]);
  const state = useSyncExternalStore(conductor?.subscribe ?? NEVER, conductor?.getState ?? (() => NO_NARRATION));
  // Handing on the same sentences again changes nothing: a conductor only ever takes what it has not.
  useEffect(() => { conductor?.update(sentences, closed); }, [conductor, sentences, closed]);
  return useMemo(() => (conductor ? { state, stop: () => conductor.stop() } : null), [conductor, state]);
}
