/**
 * Centralized Voice provider adapter for Exec.
 *
 * Every voice surface in Exec (spoken live calls, dictation-only transcription,
 * and voice previews) runs through one provider boundary backed solely by
 * Gemini 4 Live (`gemini-4-live`) over `/v1/voice/live`.
 */

import { DEFAULT_VOICE, normalizeLegacyVoice } from './characters.js';
import { LiveVoiceInput } from './live/LiveVoiceInput.js';
import type { LiveToolSpec } from './live/protocol.js';
import type { LiveVoiceInputDeps } from './live/voiceInputTypes.js';
import { GeminiRealtimeHost } from './realtime/GeminiRealtimeHost.js';
import type { RealtimeSocketFactory } from './realtime/socket.js';
import type { RealtimeHost } from './realtimeHost.js';

export type VoiceProviderId = 'gemini';

export const VOICE_PROVIDER_ID: VoiceProviderId = 'gemini';
export const VOICE_LEDGER_PROVIDER = 'google' as const;
export const VOICE_MODEL = 'gemini-4-live' as const;

const LEGACY_VOICE_MODELS: Record<string, true> = {
  // The previous Gemini pin. Saved settings and `.env` files still carry it.
  'gemini-3.8-live': true,
  'gpt-realtime': true,
  'gpt-realtime-mini': true,
  'gpt-realtime-2': true,
  'gpt-live-1': true,
};

/** `http://host` -> `ws://host/v1/voice/live`, `https://host` -> `wss://host/v1/voice/live`. */
export function relayUrl(apiBaseUrl: string): string {
  return `${apiBaseUrl.replace(/\/$/, '').replace(/^http/, 'ws')}/v1/voice/live`;
}

/**
 * Resolves a saved or requested model ID onto the supported Gemini Live model.
 * Empty values, retired OpenAI model IDs and the previous `gemini-3.8-live` pin
 * migrate cleanly to `gemini-4-live`; an explicit `models/` prefix is stripped
 * first; unknown explicit values pass through so misconfiguration fails visibly
 * rather than silently.
 */
export function normalizeVoiceModel(model?: string | null): string {
  const stripped = (model?.trim() ?? '').replace(/^models\//, '');
  if (!stripped || Object.hasOwn(LEGACY_VOICE_MODELS, stripped)) return VOICE_MODEL;
  return stripped;
}

export type VoiceAccessToken = string | { token: string; generation?: number };

export interface VoiceRealtimeHostRequest {
  model?: string;
  voice?: string;
  instructions: string;
  tools?: ReadonlyArray<LiveToolSpec>;
  /** Dictation disables speaker audio output while retaining full transcription. */
  deliverAudio?: boolean;
  socketFactory?: RealtimeSocketFactory;
  onAuthenticated?(meta: { authGeneration?: number; model: string; voice: string }): void;
}

export type VoiceLiveInputRequest = Omit<LiveVoiceInputDeps, 'url' | 'authorization'> & {
  onAuthenticated?(authGeneration: number | undefined): void;
};

export interface VoiceProviderAdapter {
  readonly id: VoiceProviderId;
  readonly ledgerProvider: typeof VOICE_LEDGER_PROVIDER;
  readonly model: typeof VOICE_MODEL;
  readonly defaultVoice: string;
  readonly liveUrl: string;
  normalizeModel(model?: string | null): string;
  normalizeVoice(voice?: string | null, fallback?: string): string;
  createRealtimeHost(request: VoiceRealtimeHostRequest): RealtimeHost;
  createLiveInput(request: VoiceLiveInputRequest): LiveVoiceInput;
}

export interface GeminiVoiceAdapterDeps {
  apiBaseUrl: string | (() => string);
  accessToken(): Promise<VoiceAccessToken>;
  socketFactory?: RealtimeSocketFactory;
}

export function createGeminiVoiceAdapter(deps: GeminiVoiceAdapterDeps): VoiceProviderAdapter {
  const currentLiveUrl = (): string =>
    relayUrl(typeof deps.apiBaseUrl === 'function' ? deps.apiBaseUrl() : deps.apiBaseUrl);
  return {
    id: VOICE_PROVIDER_ID,
    ledgerProvider: VOICE_LEDGER_PROVIDER,
    model: VOICE_MODEL,
    defaultVoice: DEFAULT_VOICE,
    get liveUrl(): string {
      return currentLiveUrl();
    },
    normalizeModel: normalizeVoiceModel,
    normalizeVoice: (voice, fallback = DEFAULT_VOICE) => {
      const trimmed = voice?.trim();
      return normalizeLegacyVoice(trimmed || fallback);
    },
    createRealtimeHost: (request) =>
      new GeminiRealtimeHost({
        get url(): string {
          return currentLiveUrl();
        },
        authorization: deps.accessToken,
        model: normalizeVoiceModel(request.model),
        voice: normalizeLegacyVoice(request.voice?.trim() || DEFAULT_VOICE),
        instructions: request.instructions,
        ...(request.tools ? { tools: request.tools } : {}),
        ...(request.deliverAudio === undefined ? {} : { deliverAudio: request.deliverAudio }),
        ...(request.onAuthenticated ? { onAuthenticated: request.onAuthenticated } : {}),
        ...(request.socketFactory ?? deps.socketFactory
          ? { socketFactory: request.socketFactory ?? deps.socketFactory }
          : {}),
      }),
    createLiveInput: ({ onAuthenticated, socketFactory, ...rest }) =>
      new LiveVoiceInput({
        ...rest,
        get url(): string {
          return currentLiveUrl();
        },
        authorization: async () => {
          const credential = await deps.accessToken();
          const generation = typeof credential === 'string' ? undefined : credential.generation;
          onAuthenticated?.(generation);
          return typeof credential === 'string' ? credential : credential.token;
        },
        ...(socketFactory ?? deps.socketFactory ? { socketFactory: socketFactory ?? deps.socketFactory } : {}),
      }),
  };
}
