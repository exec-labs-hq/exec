/**
 * Voice provider factory — config → concrete STT/TTS connectors.
 *
 * The dialogue loop and the entrypoint must not know provider names; swapping
 * providers stays a config change, not a code change. This is also where the
 * TTS output encoding is matched to the engine's playback format, so the two
 * can never disagree.
 * Data flow: VoxConfig → createVoiceStack → DialogueController + session hooks.
 */

import type { VoxConfig } from '../config.js';
import type { PlayFormat } from '../protocol/engine.js';
import type { STTConnector } from './stt/STTConnector.js';
import type { TTSConnector } from './tts/TTSConnector.js';
import { DeepgramSTT } from './stt/deepgramSTT.js';
import { ElevenLabsTTS } from './tts/elevenLabsTTS.js';
import { OpenAISTT } from './stt/openaiSTT.js';

/** Everything the dialogue loop needs from the voice providers: the two
 * connectors plus the engine playback format matching the TTS encoding. */
export interface VoiceStack {
  stt: STTConnector;
  tts: TTSConnector;
  /** Pass to `engine.play` — tells voxd how to decode the TTS chunks. */
  playFormat: PlayFormat;
}

/** Build the configured STT connector (openai-whisper | deepgram). */
export function createSTTConnector(cfg: VoxConfig): STTConnector {
  switch (cfg.stt) {
    case 'openai-whisper':
      return new OpenAISTT(cfg.whisperModel);
    case 'deepgram':
      return new DeepgramSTT({
        model: cfg.deepgramModel,
        language: cfg.deepgramLanguage,
        endpointingMs: cfg.deepgramEndpointingMs,
        mipOptOut: cfg.deepgramMipOptOut,
      });
    default:
      throw new Error(`unknown STT provider: ${cfg.stt}`);
  }
}

/**
 * Build the configured TTS connector. `ELEVENLABS_OUTPUT_FORMAT=pcm_16000`
 * opts into raw PCM (paid ElevenLabs tiers — skips MP3 decoding in the
 * engine); unset means the MP3 default that every tier supports. Returns the
 * concrete class so callers that need `playFormat` can read it.
 */
export function createTTSConnector(cfg: VoxConfig): ElevenLabsTTS {
  switch (cfg.tts) {
    case 'elevenlabs':
      return new ElevenLabsTTS(
        cfg.elevenLabsVoiceId,
        cfg.elevenLabsModelId,
        process.env.ELEVENLABS_OUTPUT_FORMAT,
      );
    default:
      throw new Error(`unknown TTS provider: ${cfg.tts}`);
  }
}

/** One-stop bundle for the entrypoint: both connectors plus the engine play
 * format guaranteed to match the TTS output encoding. */
export function createVoiceStack(cfg: VoxConfig): VoiceStack {
  const tts = createTTSConnector(cfg);
  return { stt: createSTTConnector(cfg), tts, playFormat: tts.playFormat };
}
