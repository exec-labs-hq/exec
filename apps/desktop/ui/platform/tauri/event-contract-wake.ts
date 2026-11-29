/**
 * Whether the wake phrase is being listened for. `unsupported`: this build has no model, so the
 * setting is not offered. `off`: not wanted, or signed out. `preparing`: fetching the model.
 * `listening`: the microphone is open to the engine for the phrase. `unavailable`: wanted, but the
 * model or microphone failed. The first five mirror `WakeStatus` in the Voice Input Host contract;
 * `needs_microphone` comes from the native shell, which never asks the host to listen without
 * microphone access.
 */
export type WakeStatus = 'unsupported' | 'off' | 'preparing' | 'listening' | 'unavailable' | 'needs_microphone';

export interface VoiceWakeStatusPayload {
  state: WakeStatus;
}

export interface OrchestrationChangedPayload {
  threadId: string;
}

export interface OrchestrationMessagePayload {
  threadId: string;
  runId: string;
}

export interface LoopRunChangedPayload {
  runId: string;
}
export interface SshHostsChangedPayload {
  revision?: number;
  hostId?: string;
}

export type ServiceName = 'core' | 'audio' | 'auth' | 'editor';
export type ServiceHealthState = 'healthy' | 'degraded' | 'recovering' | 'unavailable' | 'incompatible';
export interface ServiceHealthPayload {
  service: ServiceName;
  state: ServiceHealthState;
  message: string;
  retryable: boolean;
}

export interface PublicUser {
  id: string;
  email: string;
  email_verified: boolean;
  display_name: string;
  given_name: string;
  family_name: string;
  avatar_url: string;
}

export interface VoiceCaptionPayload {
  sessionId: string;
  role: 'user' | 'assistant';
  delta: string;
}

export interface DictationOnboardingPayload {
  takeId: string;
  text: string;
}
