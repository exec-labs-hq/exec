/**
 * Runtime configuration (PRD §11 tech stack; TS UI guide Part 4/7).
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export type Verbosity = 'terse' | 'standard' | 'detailed';
export type NarratorKind = 'llm' | 'template';
export type NarrationProvider = 'anthropic' | 'openai';
/** Brain provider id (impl guide §3). */
export type BrainKind = 'anthropic' | 'openai';
/** Voice approval modes (impl guide §5). */
export type ApprovalMode = 'plan' | 'assisted' | 'auto' | 'manual';
export type STTKind = 'openai-whisper' | 'deepgram';
export type TTSKind = 'elevenlabs' | 'cartesia';

export interface VoxConfig {
  cwd: string;
  brain: BrainKind;
  /** capable model that drives the agent loop. */
  brainModel: string;
  /** tool-approval policy enforced by ApprovalPolicyHook. */
  approvalMode: ApprovalMode;
  narrator: NarratorKind;
  narrationProvider: NarrationProvider;
  narrationModel: string | null;
  verbosity: Verbosity;
  stt: STTKind;
  tts: TTSKind;
  voice: boolean;
  tracePath: string;
  // Voice layer
  whisperModel: string; // OpenAI transcription model id
  deepgramModel: string;
  deepgramLanguage: string;
  deepgramEndpointingMs: number;
  deepgramMipOptOut: boolean;
  elevenLabsVoiceId: string;
  elevenLabsModelId: string;
  cartesiaVoiceId: string;
  cartesiaModelId: string;
  pttKey: string;
  // Handsfree mode (always-listening, audio barge-in) — safety-gated (§9).
  lockMode: boolean;
  lockPrerollMs: number; // audio preserved before the engine fires speech_start
  playbackBargeInSustainMs: number; // verification window while Vox is speaking
  playbackBargeInMinRms: number; // native AEC-cleaned event RMS required to interrupt playback
  playbackBargeInMaxEchoCorrelation: number; // native echo-correlation rejection threshold
  // Perception tunables, forwarded to the voxd engine via its config channel
  // (Silero VAD + Smart Turn v3 run inside the engine — PLAN.md Phase 5).
  sileroVadConfidence: number;
  sileroVadStartMs: number;
  sileroVadStopMs: number;
  smartTurnSilenceMs: number;
  smartTurnFallbackMs: number;
  smartTurnPreSpeechMs: number;
  // Action classes that ALWAYS require confirmation, any mode (§8.4).
  irreversibleAllowlist: string[];
  // Local memory engine (planning/features/2026-07-10-local-memory-engine.md).
  /** Opt-in: spawn the `voxm` sidecar and wire memory tools/context. Off by
   * default until the engine has shipped through onboarding/UI review. */
  memoryEnabled: boolean;
  /** Stable local identity for memory scoping — not an account system, just
   * the `MemoryScope.userId` every local node/edge is filed under. */
  memoryUserId: string;
  /** Dev-only: disable voxm's encryption-at-rest so local files are readable
   * during development. Never set true in a production build. */
  memoryDevPlaintext: boolean;
}

export function defaultConfig(): VoxConfig {
  return {
    cwd: '.',
    brain: 'anthropic',
    brainModel: 'claude-sonnet-4-6',
    approvalMode: 'assisted',
    narrator: 'llm',
    narrationProvider: 'anthropic',
    narrationModel: null,
    verbosity: 'standard',
    stt: 'openai-whisper',
    tts: 'cartesia',
    voice: false,
    tracePath: 'traces/narratebench.jsonl',
    whisperModel: 'whisper-1',
    deepgramModel: 'nova-3',
    deepgramLanguage: 'en',
    deepgramEndpointingMs: 300,
    deepgramMipOptOut: true,
    elevenLabsVoiceId: 'EXAVITQu4vr4xnSDxMaL',
    elevenLabsModelId: 'eleven_flash_v2_5',
    cartesiaVoiceId: '47c38ca4-5f35-497b-b1a3-415245fb35e1',
    cartesiaModelId: 'sonic-3.5',
    pttKey: 'space',
    lockMode: false,
    lockPrerollMs: 500,
    playbackBargeInSustainMs: 180,
    playbackBargeInMinRms: 0.03,
    playbackBargeInMaxEchoCorrelation: 0.65,
    sileroVadConfidence: 0.7,
    sileroVadStartMs: 120,
    sileroVadStopMs: 250,
    smartTurnSilenceMs: 450,
    smartTurnFallbackMs: 3000,
    smartTurnPreSpeechMs: 500,
    irreversibleAllowlist: ['delete', 'push', 'send', 'deploy', 'payment'],
    memoryEnabled: false,
    memoryUserId: 'local-user',
    memoryDevPlaintext: false,
  };
}

// --- persisted config (~/.vox/config.json) --------------------------------
// Prefs only — never secrets (those live in the keychain, see secrets.ts).

export const CONFIG_DIR = join(homedir(), '.vox');
export const CONFIG_PATH = join(CONFIG_DIR, 'config.json');

const PERSISTED_KEYS = [
  'brain',
  'brainModel',
  'approvalMode',
  'narrator',
  'narrationProvider',
  'narrationModel',
  'verbosity',
  'stt',
  'tts',
  'whisperModel',
  'deepgramModel',
  'deepgramLanguage',
  'deepgramEndpointingMs',
  'deepgramMipOptOut',
  'elevenLabsVoiceId',
  'elevenLabsModelId',
  'cartesiaVoiceId',
  'cartesiaModelId',
  'pttKey',
  'lockMode',
  'lockPrerollMs',
  'playbackBargeInSustainMs',
  'playbackBargeInMinRms',
  'playbackBargeInMaxEchoCorrelation',
  'sileroVadConfidence',
  'sileroVadStartMs',
  'sileroVadStopMs',
  'smartTurnSilenceMs',
  'smartTurnFallbackMs',
  'smartTurnPreSpeechMs',
  'memoryEnabled',
  'memoryUserId',
  'memoryDevPlaintext',
] as const;

/** Partial prefs persisted on disk (empty if none / unreadable). */
export function loadPersisted(): Partial<VoxConfig> {
  try {
    return JSON.parse(readFileSync(CONFIG_PATH, 'utf-8')) as Partial<VoxConfig>;
  } catch {
    return {};
  }
}

/** Defaults ← persisted prefs (env + flags overlay later). */
export function loadConfig(): VoxConfig {
  return { ...defaultConfig(), ...loadPersisted() };
}

/** Write the persistable subset (no secrets, no runtime fields). */
export function saveConfig(cfg: VoxConfig): void {
  mkdirSync(CONFIG_DIR, { recursive: true });
  const out: Record<string, unknown> = {};
  for (const k of PERSISTED_KEYS) out[k] = cfg[k];
  writeFileSync(CONFIG_PATH, JSON.stringify(out, null, 2));
}

export function voiceConfig(cfg: VoxConfig): Record<string, string> {
  return { stt: cfg.stt, tts: cfg.tts };
}

const DEFAULT_BRAIN_MODEL: Record<BrainKind, string> = {
  anthropic: 'claude-sonnet-4-6',
  openai: 'gpt-4o',
};

/** Resolve the brain model for the selected provider, swapping in a sane
 * default when the configured model belongs to the other provider. */
export function resolveBrainModel(cfg: VoxConfig): string {
  const m = cfg.brainModel;
  if (cfg.brain === 'openai' && /^claude/i.test(m)) return DEFAULT_BRAIN_MODEL.openai;
  if (cfg.brain === 'anthropic' && /^(gpt|o\d)/i.test(m)) return DEFAULT_BRAIN_MODEL.anthropic;
  return m;
}

export function resolvedTracePath(cfg: VoxConfig): string {
  return join(cfg.cwd, cfg.tracePath);
}

/** Overlay environment variables (call after loadDotenv). */
export function applyEnv(cfg: VoxConfig): VoxConfig {
  const e = process.env;
  if (e.VOX_BRAIN) cfg.brain = e.VOX_BRAIN as BrainKind;
  if (e.VOX_BRAIN_MODEL) cfg.brainModel = e.VOX_BRAIN_MODEL;
  if (e.ANTHROPIC_MODEL) cfg.brainModel = e.ANTHROPIC_MODEL;
  if (e.VOX_APPROVAL_MODE) cfg.approvalMode = e.VOX_APPROVAL_MODE as ApprovalMode;
  if (e.VOX_STT) cfg.stt = e.VOX_STT as STTKind;
  else if (e.DEEPGRAM_API_KEY && cfg.stt === 'openai-whisper') cfg.stt = 'deepgram';
  if (e.VOX_TTS) cfg.tts = e.VOX_TTS as TTSKind;
  if (e.VOX_NARRATION_PROVIDER)
    cfg.narrationProvider = e.VOX_NARRATION_PROVIDER as NarrationProvider;
  if (e.VOX_NARRATION_MODEL) cfg.narrationModel = e.VOX_NARRATION_MODEL;
  if (e.VOX_STT_MODEL) cfg.whisperModel = e.VOX_STT_MODEL;
  if (e.DEEPGRAM_MODEL) cfg.deepgramModel = e.DEEPGRAM_MODEL;
  if (e.DEEPGRAM_LANGUAGE) cfg.deepgramLanguage = e.DEEPGRAM_LANGUAGE;
  if (e.DEEPGRAM_ENDPOINTING_MS) cfg.deepgramEndpointingMs = Number(e.DEEPGRAM_ENDPOINTING_MS);
  if (e.DEEPGRAM_MIP_OPT_OUT)
    cfg.deepgramMipOptOut = e.DEEPGRAM_MIP_OPT_OUT === '1' || e.DEEPGRAM_MIP_OPT_OUT === 'true';
  if (e.ELEVENLABS_VOICE_ID) cfg.elevenLabsVoiceId = e.ELEVENLABS_VOICE_ID;
  if (e.ELEVENLABS_MODEL_ID) cfg.elevenLabsModelId = e.ELEVENLABS_MODEL_ID;
  if (e.CARTESIA_VOICE_ID) cfg.cartesiaVoiceId = e.CARTESIA_VOICE_ID;
  if (e.CARTESIA_MODEL_ID) cfg.cartesiaModelId = e.CARTESIA_MODEL_ID;
  if (e.CARTESIA_API_KEY && !e.VOX_TTS) cfg.tts = 'cartesia';
  if (e.VOX_PTT_KEY) cfg.pttKey = e.VOX_PTT_KEY;
  if (e.VOX_LOCK_MODE) cfg.lockMode = e.VOX_LOCK_MODE === '1' || e.VOX_LOCK_MODE === 'true';
  if (e.VOX_LOCK_PREROLL_MS) cfg.lockPrerollMs = Number(e.VOX_LOCK_PREROLL_MS);
  if (e.VOX_PLAYBACK_BARGE_IN_SUSTAIN_MS)
    cfg.playbackBargeInSustainMs = Number(e.VOX_PLAYBACK_BARGE_IN_SUSTAIN_MS);
  if (e.VOX_PLAYBACK_BARGE_IN_MIN_RMS)
    cfg.playbackBargeInMinRms = Number(e.VOX_PLAYBACK_BARGE_IN_MIN_RMS);
  if (e.VOX_PLAYBACK_BARGE_IN_MAX_ECHO_CORRELATION)
    cfg.playbackBargeInMaxEchoCorrelation = Number(
      e.VOX_PLAYBACK_BARGE_IN_MAX_ECHO_CORRELATION,
    );
  if (e.VOX_SILERO_VAD_CONFIDENCE) cfg.sileroVadConfidence = Number(e.VOX_SILERO_VAD_CONFIDENCE);
  if (e.VOX_SILERO_VAD_START_MS) cfg.sileroVadStartMs = Number(e.VOX_SILERO_VAD_START_MS);
  if (e.VOX_SILERO_VAD_STOP_MS) cfg.sileroVadStopMs = Number(e.VOX_SILERO_VAD_STOP_MS);
  if (e.VOX_SMART_TURN_SILENCE_MS) cfg.smartTurnSilenceMs = Number(e.VOX_SMART_TURN_SILENCE_MS);
  if (e.VOX_SMART_TURN_FALLBACK_MS) cfg.smartTurnFallbackMs = Number(e.VOX_SMART_TURN_FALLBACK_MS);
  if (e.VOX_SMART_TURN_PRE_SPEECH_MS)
    cfg.smartTurnPreSpeechMs = Number(e.VOX_SMART_TURN_PRE_SPEECH_MS);
  return cfg;
}
