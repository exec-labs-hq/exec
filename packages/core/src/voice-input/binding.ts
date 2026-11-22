/**
 * What a bound conversation is: which chat, and how it is heard and answered.
 *
 * Both spoken calls and dictation run through Exec's centralized Gemini 3.8 Live
 * provider adapter (`gemini-3.8-live` and the Gemini voice catalog). Legacy saved
 * OpenAI model or voice names migrate cleanly to the Gemini defaults while an
 * unknown explicit voice or model stays as given and fails visibly.
 */

import { normalizeLegacyVoice } from '../voice/characters.js';
import { normalizeVoiceModel } from '../voice/provider.js';
import type { VoiceBinding } from './hostTypes.js';

export interface BindingRequest {
  conversationId: string | null;
  /** The voice model, if the host named one. */
  model?: string | undefined;
  /** The voice preset, if the person picked one. Empty means no pick. */
  voice?: string | undefined;
  spokenReplies?: boolean | undefined;
}

export interface BindingDefaults {
  model: string;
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
    model: normalizeVoiceModel(named(request.model) ?? previous?.model ?? defaults.model),
    voice: resolveCallVoice(request.voice, previous?.voice ?? defaults.voice),
    spokenReplies: request.spokenReplies ?? previous?.spokenReplies ?? false,
  };
}
