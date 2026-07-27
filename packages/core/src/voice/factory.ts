/** Hosted voice connector factory. Provider credentials and transport live in the Exec API. */
import type { VoxConfig } from '../config.js';
import type { PlayFormat } from '../protocol/engine.js';
import type { STTConnector } from './stt/STTConnector.js';
import type { TTSConnector } from './tts/TTSConnector.js';
import { HostedInferenceClient } from '../inference/client.js';
import { HostedSTT, HostedTTS } from '../inference/hostedVoice.js';

export interface VoiceStack {
  stt: STTConnector;
  tts: TTSConnector;
  playFormat: PlayFormat;
}
export function createSTTConnector(cfg: VoxConfig, client: HostedInferenceClient): STTConnector {
  return cfg.stt === 'deepgram'
    ? new HostedSTT(client, 'deepgram', cfg.deepgramModel, cfg.deepgramLanguage)
    : new HostedSTT(client, 'openai', cfg.whisperModel, 'en');
}
export function createTTSConnector(cfg: VoxConfig, client: HostedInferenceClient): HostedTTS {
  return cfg.tts === 'cartesia'
    ? new HostedTTS(client, 'cartesia', cfg.cartesiaModelId, cfg.cartesiaVoiceId, 'pcm16k')
    : new HostedTTS(client, 'elevenlabs', cfg.elevenLabsModelId, cfg.elevenLabsVoiceId, 'mp3');
}
export function createVoiceStack(cfg: VoxConfig, client: HostedInferenceClient): VoiceStack {
  const tts = createTTSConnector(cfg, client);
  return { stt: createSTTConnector(cfg, client), tts, playFormat: tts.playFormat };
}
