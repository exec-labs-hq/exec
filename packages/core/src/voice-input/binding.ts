/**
 * What a bound conversation is: which chat, and how it is heard and answered.
 *
 * There are two voices in Exec and they come from different places. The spoken call's voice is a
 * Gemini voice: the person's saved pick, else `EXEC_LIVE_VOICE`, else the default. Dictation into a
 * chat uses the separate OpenAI realtime endpoint, whose model comes from `EXEC_REALTIME_MODEL` and
 * which is never given a spoken-call voice. Every source of the call's voice meets here, so a stale
 * OpenAI voice name (a saved preference, a set_voice command, the environment) cannot reach Gemini:
 * it becomes the default, while an unknown explicit name stays as given and fails visibly.
 */

import { normalizeLegacyVoice } from '../voice/characters.js';
import type { VoiceBinding } from './hostTypes.js';

export interface BindingRequest {
  conversationId: string | null;
  /** The dictation model, if the host named one. */
  model?: string | undefined;
  /** The spoken call's voice, if the person picked one. Empty means no pick. */
  voice?: string | undefined;
  spokenReplies?: boolean | undefined;
}

export interface BindingDefaults {
  /** The dictation model when none is named. */
  model: string;
  /** The spoken call's voice when none is picked: `loadConfig` plus `EXEC_LIVE_VOICE`. */
  voice: string;
}

const named = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
};

/** The voice a spoken call uses: the pick, else `fallback`, never an OpenAI voice name. */
export function resolveCallVoice(pick: string | undefined, fallback: string): string {
  return normalizeLegacyVoice(named(pick) ?? fallback);
}

/** The binding after `request`: anything the request leaves out keeps its previous value. */
export function resolveBinding(previous: VoiceBinding | null, request: BindingRequest, defaults: BindingDefaults): VoiceBinding {
  return {
    conversationId: request.conversationId,
    model: named(request.model) ?? previous?.model ?? defaults.model,
    voice: resolveCallVoice(request.voice, previous?.voice ?? defaults.voice),
    spokenReplies: request.spokenReplies ?? previous?.spokenReplies ?? false,
  };
}
