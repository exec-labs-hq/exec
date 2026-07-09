/**
 * useVoiceKeys — mirror the live held-state of the two voice modifier keys.
 * Why: the onboarding tutorials light each keycap (right Option, right Command)
 * the instant it's physically pressed — one by one for the hands-free chord —
 * which needs finer granularity than the FSM state gives.
 * How it fits: fn_key.rs tap → voicekeys:changed (emitted only while onboarding
 * is visible) → useCoreEvent → setState. Starts all-false; resets to false as
 * keys release.
 */
import { useState } from 'react';
import type { VoiceKeysPayload } from '../events.js';
import { useCoreEvent } from './use-core-event.js';

/** Live { right_option, right_command } held-state; both false until the first
 * key press (and again once released). */
export function useVoiceKeys(): VoiceKeysPayload {
  const [keys, setKeys] = useState<VoiceKeysPayload>({ right_option: false, right_command: false });
  useCoreEvent('voicekeys:changed', setKeys);
  return keys;
}
