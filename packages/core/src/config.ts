/**
 * Local configuration retained after the Harness Host cutover.
 *
 * Harness credentials, models, slash commands, and coding policies belong to
 * their individual harnesses. This file contains only local audio preferences
 * used by the desktop-owned Voice Input Host.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_VOICE, normalizeLegacyVoice } from './voice/characters.js';

export interface VoxConfig {
  cwd: string;
  voiceHost: 'gpt';
  realtimeModel: string;
  realtimeVoice: string;
  turnDetection: 'server_vad' | 'semantic_vad';
  sileroVadConfidence: number;
  sileroVadStartMs: number;
  sileroVadStopMs: number;
  turnFallbackMs: number;
  turnPreSpeechMs: number;
}

export const CONFIG_DIR = join(homedir(), '.exec');
export const CONFIG_PATH = join(CONFIG_DIR, 'config.json');

const PERSISTED_KEYS = [
  'voiceHost',
  'realtimeModel',
  'realtimeVoice',
  'turnDetection',
  'sileroVadConfidence',
  'sileroVadStartMs',
  'sileroVadStopMs',
  'turnFallbackMs',
  'turnPreSpeechMs',
] as const;

export function defaultConfig(): VoxConfig {
  return {
    cwd: '.',
    voiceHost: 'gpt',
    realtimeModel: 'gpt-realtime',
    realtimeVoice: DEFAULT_VOICE,
    turnDetection: 'server_vad',
    sileroVadConfidence: 0.7,
    sileroVadStartMs: 120,
    sileroVadStopMs: 250,
    turnFallbackMs: 3000,
    turnPreSpeechMs: 500,
  };
}

export function loadPersisted(): Partial<VoxConfig> {
  try {
    return JSON.parse(readFileSync(CONFIG_PATH, 'utf8')) as Partial<VoxConfig>;
  } catch {
    return {};
  }
}

export function loadConfig(): VoxConfig {
  const config = { ...defaultConfig(), ...loadPersisted() };
  return { ...config, realtimeVoice: normalizeLegacyVoice(config.realtimeVoice) };
}

export function saveConfig(config: VoxConfig): void {
  mkdirSync(CONFIG_DIR, { recursive: true });
  const persisted: Record<string, unknown> = {};
  for (const key of PERSISTED_KEYS) persisted[key] = config[key];
  writeFileSync(CONFIG_PATH, JSON.stringify(persisted, null, 2));
}

export function applyEnv(config: VoxConfig): VoxConfig {
  const next = { ...config };
  if (process.env.EXEC_REALTIME_MODEL) next.realtimeModel = process.env.EXEC_REALTIME_MODEL;
  // The spoken call's voice. EXEC_REALTIME_VOICE belongs to the separate OpenAI dictation endpoint
  // and is read by the API, never here: it names an OpenAI voice that Gemini cannot speak.
  next.realtimeVoice = normalizeLegacyVoice(process.env.EXEC_LIVE_VOICE || next.realtimeVoice);
  if (process.env.EXEC_TURN_DETECTION === 'server_vad' || process.env.EXEC_TURN_DETECTION === 'semantic_vad') {
    next.turnDetection = process.env.EXEC_TURN_DETECTION;
  }
  if (process.env.EXEC_SILERO_VAD_CONFIDENCE) next.sileroVadConfidence = Number(process.env.EXEC_SILERO_VAD_CONFIDENCE);
  if (process.env.EXEC_SILERO_VAD_START_MS) next.sileroVadStartMs = Number(process.env.EXEC_SILERO_VAD_START_MS);
  if (process.env.EXEC_SILERO_VAD_STOP_MS) next.sileroVadStopMs = Number(process.env.EXEC_SILERO_VAD_STOP_MS);
  if (process.env.EXEC_TURN_FALLBACK_MS) next.turnFallbackMs = Number(process.env.EXEC_TURN_FALLBACK_MS);
  if (process.env.EXEC_TURN_PRE_SPEECH_MS) next.turnPreSpeechMs = Number(process.env.EXEC_TURN_PRE_SPEECH_MS);
  return next;
}
