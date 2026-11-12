import { useEffect, useRef, useState } from 'react';

import { useCoreEvent } from '../../../components/hooks/index.js';
import type { SessionState } from '../../../platform/tauri/event-contract.js';
import { getState } from '../../../platform/tauri/state.js';
import { savedTalkKeys } from '../../../platform/tauri/voice-settings.js';
import { talkKeycaps } from '../../settings/voice/public.js';
import type { TalkKeyCues } from '../model/talk-key-lines.js';

/** Long enough to read two short lines; the person is mid-sentence, not looking for it. */
export const UNHEARD_HINT_MS = 4_000;

/** States in which the talk keys are down, so a "not listening" hint is already out of date. */
const KEYS_DOWN: ReadonlySet<SessionState> = new Set(['ptt_capture', 'ptt_arming']);

/**
 * What the talk keys did that the call's own state cannot say. Every window hears the same native
 * events, so the floating pill and the docked call agree without passing anything between them.
 */
export function useTalkKeyCues(): TalkKeyCues {
  const [handsFree, setHandsFree] = useState(false);
  // A count, so a second hint restarts the clock instead of being swallowed by the first.
  const [unheard, setUnheard] = useState(0);
  const heard = useRef(false);

  useCoreEvent('state:changed', (next) => {
    heard.current = true;
    setHandsFree(next.mode === 'hands_free');
    if (next.state === 'idle' || KEYS_DOWN.has(next.state)) setUnheard(0);
  });
  useCoreEvent('voice:unheard', () => setUnheard((count) => count + 1));

  // A window opened mid-call has missed the transition, so it reads the current state once.
  useEffect(() => {
    void getState().then(({ state }) => {
      if (!heard.current && state) setHandsFree(state.mode === 'hands_free');
    }, () => undefined);
  }, []);

  useEffect(() => {
    if (unheard === 0) return undefined;
    const timer = setTimeout(() => setUnheard(0), UNHEARD_HINT_MS);
    return () => clearTimeout(timer);
  }, [unheard]);

  return { handsFree, unheard: unheard > 0 };
}

/** The person's talk keys as their symbols, such as "⌥ ⌘", read when a hint is drawn. */
export const talkKeysLabel = (): string => talkKeycaps(savedTalkKeys()).map((key) => key.symbol).join(' ');
