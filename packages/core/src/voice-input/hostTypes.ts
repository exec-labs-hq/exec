/** Host state shared by composition, engine boot and command dispatch. */
import type { VoxConfig } from '../config.js';
import type { EngineClient } from '../audio/engineClient.js';
import type { EngineSubstrate } from '../voice/realtime/engineSubstrate.js';
import type { VoiceProviderAdapter } from '../voice/provider.js';
import type { NoiseReduction } from '../voice/realtime/sessionConfig.js';
import type { DictationSession } from './lazyDictationBuffer.js';
import type { LiveVoiceInput } from '../voice/live/LiveVoiceInput.js';

export interface VoiceBinding {
  /** `null` for a spoken call that is not tied to a chat (the Tasks destination). */
  conversationId: string | null;
  model: string;
  voice: string;
  spokenReplies: boolean;
}

export interface Runtime {
  cfg: VoxConfig;
  apiBaseUrl: string;
  resolveApiBaseUrl?: () => string;
  engine: EngineClient;
  substrate: EngineSubstrate;
  voiceAdapter: VoiceProviderAdapter;
  engineOk: boolean;
  noiseReduction: NoiseReduction;
  ensureEngineStarted(): Promise<boolean>;
  unsubscribeEngineEvents(): void;
}

export interface VoiceHostState {
  voiceSession: DictationSession | null;
  liveInput: LiveVoiceInput | null;
  liveSpeaking: boolean;
  liveThinking: boolean;
  liveCallUp: boolean;
  captureWasOpen: boolean;
  voiceBinding: VoiceBinding | null;
  voiceSessionGeneration: number;
  pttHeld: boolean;
  handsfreeLocked: boolean;
  voiceMuted: boolean;
  /** A dictation take holds the microphone open. Independent of any call or talk key. */
  dictating?: boolean;
  shuttingDown: boolean;
}
