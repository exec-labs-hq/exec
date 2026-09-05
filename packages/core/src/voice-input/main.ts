/**
 * Voice Input Host.
 *
 * This is the retained microphone process after the Exec-authored coding
 * runtime was retired.  It owns only audio capture, realtime transcription,
 * microphone privacy, and Memory Hub's local maintenance API.
 *
 * A final transcript is emitted to the desktop.  The desktop sends that exact
 * text through the already selected Harness Host session.  This process never
 * selects a harness or model, runs a coding turn, invokes a coding tool, or
 * produces an assistant coding response.
 *
 * Its wire contract accepts no coding command, model selection, or native
 * harness action.
 */

import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { ensureModels } from '../audio/models.js';
import { EngineClient } from '../audio/engineClient.js';
import { applyEnv, CONFIG_DIR, loadConfig, type VoxConfig } from '../config.js';
import { loadRepoDotenv } from '../env.js';
import { configureProcessDiagnostics, DiagnosticRecorder } from '../diagnostics/recorder.js';
import { ExecmClient } from '../memory/execmClient.js';
import { VoiceInputMemoryService } from './memoryService.js';
import {
  VOICE_INPUT_PROTOCOL_VERSION,
  encodeVoiceInputMessage,
  parseHostToVoiceInput,
  type HostToVoiceInput,
  type VoiceInputToHost,
} from './protocol.js';
import { VoxAccessTokenHolder } from './accessToken.js';
import { buildVoiceTaskInputPrompt } from './prompt.js';
import { VoiceInputSession } from './session.js';
import { EngineSubstrate } from '../voice/realtime/engineSubstrate.js';
import { RealtimeCredentials } from '../voice/realtime/credentials.js';
import {
  noiseReductionForOutputDevice,
  resolveTranscriptionLanguage,
  type NoiseReduction,
} from '../voice/realtime/sessionConfig.js';

interface VoiceBinding {
  conversationId: string;
  model: string;
  voice: string;
}

interface Runtime {
  cfg: VoxConfig;
  engine: EngineClient;
  substrate: EngineSubstrate;
  credentials: RealtimeCredentials;
  memory: VoiceInputMemoryService;
  engineOk: boolean;
  noiseReduction: NoiseReduction;
}

let runtime: Runtime | null = null;
let voiceSession: VoiceInputSession | null = null;
let voiceBinding: VoiceBinding | null = null;
let voiceSessionGeneration = 0;
let pttHeld = false;
let handsfreeLocked = false;
let voiceMuted = false;
let shuttingDown = false;
let stdinClosedEarly = false;
const pending: HostToVoiceInput[] = [];
const diagnostics = DiagnosticRecorder.fromEnvironment('exec.voice-input', 'core');
configureProcessDiagnostics(diagnostics);

function send(message: VoiceInputToHost, onFlushed?: () => void): void {
  process.stdout.write(encodeVoiceInputMessage(message), onFlushed);
}

function diag(message: string): void {
  process.stderr.write(`[voice-input] ${message}\n`);
}

function fatal(message: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  diag(`fatal: ${message}`);
  send({ t: 'fatal', message }, () => void diagnostics.close().finally(() => process.exit(1)));
  setTimeout(() => void diagnostics.close().finally(() => process.exit(1)), 2000).unref();
}

process.on('uncaughtException', (error) => {
  diag(`uncaughtException: ${error.stack ?? error.message}`);
  fatal(`uncaught exception: ${error.message}`);
});

process.on('unhandledRejection', (reason) => {
  const error = reason instanceof Error ? reason : new Error(String(reason));
  diag(`unhandledRejection: ${error.stack ?? error.message}`);
  fatal(`unhandled rejection: ${error.message}`);
});

const accessToken = new VoxAccessTokenHolder((minValiditySeconds, observedGeneration) => {
  send({
    t: 'auth_token_required',
    min_validity_seconds: minValiditySeconds,
    observed_generation: observedGeneration,
  });
});

const input = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false });

input.on('line', (raw) => {
  const line = raw.trim();
  if (line.length === 0) return;

  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    diag('ignoring non-JSON stdin line');
    return;
  }

  const message = parseHostToVoiceInput(value);
  if (!message) {
    diag('ignoring invalid host message');
    return;
  }
  if (message.t === 'hello') {
    if (message.v !== VOICE_INPUT_PROTOCOL_VERSION) {
      fatal(`protocol version mismatch: host v${message.v}, voice input v${VOICE_INPUT_PROTOCOL_VERSION}`);
    }
    return;
  }
  if (message.t === 'auth_session') {
    accessToken.update(message.access_token, message.expires_at, message.generation);
    return;
  }
  if (message.t === 'auth_cleared') {
    accessToken.clear();
    return;
  }
  if (!runtime) {
    pending.push(message);
    return;
  }
  dispatch(runtime, message);
});

input.on('close', () => {
  if (!runtime) {
    stdinClosedEarly = true;
    return;
  }
  void shutdown(runtime);
});

function dispatch(active: Runtime, message: HostToVoiceInput): void {
  switch (message.t) {
    case 'bind_conversation':
      void bindConversation(active, message.conversation_id, message.realtime_model, message.realtime_voice);
      return;
    case 'unbind_conversation':
      if (voiceBinding?.conversationId === message.conversation_id) void clearBinding(active);
      return;
    case 'release_voice':
      pttHeld = false;
      handsfreeLocked = false;
      applyCaptureGate(active);
      return;
    case 'toggle_capture':
      pttHeld = !pttHeld;
      applyCaptureGate(active);
      return;
    case 'ptt_start':
      pttHeld = true;
      applyCaptureGate(active);
      return;
    case 'ptt_stop':
      pttHeld = false;
      applyCaptureGate(active);
      return;
    case 'handsfree_start':
      handsfreeLocked = true;
      applyCaptureGate(active);
      return;
    case 'handsfree_stop':
      handsfreeLocked = false;
      applyCaptureGate(active);
      return;
    case 'barge_in':
      voiceSession?.bargeIn();
      return;
    case 'set_voice_muted':
      voiceMuted = message.muted;
      applyCaptureGate(active);
      return;
    case 'retry_voice':
      if (voiceBinding) void bindConversation(active, voiceBinding.conversationId);
      return;
    case 'memory_search':
      void active.memory.search(message.query, message.kind);
      return;
    case 'memory_get':
      void active.memory.get(message.id);
      return;
    case 'memory_list':
      void active.memory.list(message.filters, message.limit, message.cursor);
      return;
    case 'memory_create':
      void active.memory.create(message.node, message.edges);
      return;
    case 'memory_update':
      void active.memory.update(message.id, message.patch);
      return;
    case 'memory_delete':
      void active.memory.delete(message.id);
      return;
    case 'memory_pin':
      void active.memory.setPinned(message.id, message.pinned);
      return;
    case 'memory_forget':
      void active.memory.forget(message.id);
      return;
    case 'memory_get_stats':
      void active.memory.getStats();
      return;
    case 'shutdown':
      void shutdown(active);
      return;
    case 'hello':
    case 'auth_session':
    case 'auth_cleared':
      return;
  }
}

function captureOpen(): boolean {
  return !voiceMuted && (pttHeld || handsfreeLocked);
}

function applyCaptureGate(active: Runtime, publish = true): void {
  active.engine.config({ muted: !captureOpen() });
  if (publish) publishSnapshot();
}

async function bindConversation(
  active: Runtime,
  conversationId: string,
  requestedModel?: string,
  requestedVoice?: string,
): Promise<void> {
  if (shuttingDown) return;
  const previous = voiceBinding;
  const binding: VoiceBinding = {
    conversationId,
    model: nonEmpty(requestedModel) ?? previous?.model ?? active.cfg.realtimeModel,
    voice: nonEmpty(requestedVoice) ?? previous?.voice ?? active.cfg.realtimeVoice,
  };
  voiceBinding = binding;
  const generation = ++voiceSessionGeneration;
  const oldSession = voiceSession;
  voiceSession = null;
  await oldSession?.stop();
  if (shuttingDown || generation !== voiceSessionGeneration || !active.engineOk) {
    publishSnapshot(active.engineOk ? null : 'Microphone input is unavailable.');
    return;
  }

  const next = new VoiceInputSession({
    substrate: active.substrate,
    credentials: active.credentials,
    config: {
      model: binding.model,
      voice: binding.voice,
      turnDetection: active.cfg.turnDetection,
      noiseReduction: active.noiseReduction,
      instructions: buildVoiceTaskInputPrompt(),
      transcriptionLanguage: resolveTranscriptionLanguage(),
      surface: 'console',
    },
    onSessionStarted: (record) =>
      send({
        t: 'realtime_session_started',
        conversation_id: binding.conversationId,
        realtime_session_id: record.id,
        ...(record.predecessorId ? { predecessor_id: record.predecessorId } : {}),
        provider: record.provider,
        model: record.model,
        voice: record.voice,
        surface: record.surface,
        started_at: record.startedAt,
      }),
    onSessionEnded: (id, reason) =>
      send({
        t: 'realtime_session_ended',
        realtime_session_id: id,
        reason,
        ended_at: Date.now(),
      }),
    onTranscript: (record) => {
      if (voiceBinding?.conversationId !== binding.conversationId) return;
      send({
        t: 'realtime_transcript',
        conversation_id: binding.conversationId,
        realtime_session_id: record.realtimeSessionId,
        message_id: record.id,
        text: record.text,
        created_at: record.createdAt,
      });
    },
    onUsage: (record) =>
      send({
        t: 'realtime_usage',
        realtime_session_id: record.realtimeSessionId,
        request_id: record.requestId,
        provider: 'openai',
        model: record.model,
        input_tokens: record.inputTokens,
        output_tokens: record.outputTokens,
        cached_read_tokens: record.cachedReadTokens,
        audio_input_tokens: record.audioInputTokens,
        audio_output_tokens: record.audioOutputTokens,
        total_tokens: record.totalTokens,
        created_at: record.createdAt,
      }),
    onUnavailable: () => publishSnapshot('Microphone input is temporarily unavailable.'),
    newId: randomUUID,
  });
  voiceSession = next;
  try {
    await next.start();
    publishSnapshot();
  } catch (error) {
    if (voiceSession === next) voiceSession = null;
    diag(`voice input unavailable (${errorMessage(error)})`);
    publishSnapshot('Microphone input is temporarily unavailable.');
  }
}

async function clearBinding(active: Runtime): Promise<void> {
  voiceBinding = null;
  voiceSessionGeneration += 1;
  const session = voiceSession;
  voiceSession = null;
  await session?.stop();
  pttHeld = false;
  handsfreeLocked = false;
  applyCaptureGate(active);
}

function publishSnapshot(error: string | null = null): void {
  const binding = voiceBinding;
  const state = handsfreeLocked ? 'locked' : pttHeld && !voiceMuted ? 'listening' : 'idle';
  send({
    t: 'voice_snapshot',
    ...(binding ? { conversation_id: binding.conversationId } : {}),
    state: error ? 'error' : state,
    muted: voiceMuted,
    ...(error ? { error } : {}),
  });
}

async function boot(): Promise<Runtime> {
  loadRepoDotenv();
  const cfg = applyEnv(loadConfig());
  const engine = new EngineClient();
  let noiseReduction: NoiseReduction = 'near_field';
  engine.onDevices(({ output }) => {
    const next = noiseReductionForOutputDevice(output);
    if (next === noiseReduction) return;
    noiseReduction = next;
    if (runtime) {
      runtime.noiseReduction = next;
      if (voiceBinding) void bindConversation(runtime, voiceBinding.conversationId);
    }
  });
  engine.onError((error) => diag(`audio engine: ${error.message}`));
  engine.config({
    ship_all: false,
    vad_confidence: cfg.sileroVadConfidence,
    vad_start_ms: cfg.sileroVadStartMs,
    vad_stop_ms: cfg.sileroVadStopMs,
    fallback_ms: cfg.turnFallbackMs,
    pre_speech_ms: cfg.turnPreSpeechMs,
  });

  let lastLevelAt = 0;
  engine.onFrame((pcm) => {
    if (shuttingDown || !runtime) return;
    const now = Date.now();
    if (now - lastLevelAt < 33) return;
    lastLevelAt = now;
    send({ t: 'level', v: frameRms(pcm) });
  });

  let execm: ExecmClient | undefined;
  if (cfg.memoryEnabled) {
    const candidate = new ExecmClient({
      dataDir: join(CONFIG_DIR, 'memory'),
      devPlaintext: cfg.memoryDevPlaintext,
    });
    try {
      await candidate.start();
      execm = candidate;
    } catch (error) {
      diag(`memory engine unavailable (${errorMessage(error)})`);
    }
  }

  let engineOk = true;
  try {
    await engine.start();
  } catch (error) {
    engineOk = false;
    diag(`audio engine unavailable (${errorMessage(error)})`);
  }

  const memory = new VoiceInputMemoryService({
    sessionId: () => voiceBinding?.conversationId ?? 'voice-input',
    execm,
    emit: (kind, payload) => send({
      t: 'memory_event',
      conversation_id: voiceBinding?.conversationId ?? 'voice-input',
      kind,
      payload,
    }),
    diag,
  });

  const active: Runtime = {
    cfg,
    engine,
    substrate: new EngineSubstrate(engine),
    credentials: new RealtimeCredentials({
      baseURL: process.env.EXEC_API_BASE_URL ?? 'http://127.0.0.1:8080',
      tokens: accessToken,
    }),
    memory,
    engineOk,
    noiseReduction,
  };
  applyCaptureGate(active, false);
  send({
    t: 'ready',
    v: VOICE_INPUT_PROTOCOL_VERSION,
    voice_ok: accessToken.get(0) !== null,
    engine_ok: engineOk,
    realtime_model: cfg.realtimeModel,
  });
  publishSnapshot();

  void ensureModels().then(
    (models) => {
      if (!shuttingDown) active.engine.config({ silero_model: models.sileroModel, ship_all: false });
    },
    (error: unknown) => diag(`voice perception model unavailable (${errorMessage(error)})`),
  );
  return active;
}

async function shutdown(active: Runtime): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  const hardExit = setTimeout(() => process.exit(0), 4000);
  hardExit.unref();
  try {
    await voiceSession?.stop();
    voiceSession = null;
    await active.engine.stop();
  } catch (error) {
    diag(`shutdown error (${errorMessage(error)})`);
  }
  await diagnostics.close();
  process.exit(0);
}

function frameRms(pcm: Buffer): number {
  const samples = pcm.length >> 1;
  if (samples === 0) return 0;
  let sum = 0;
  for (let offset = 0; offset < pcm.length; offset += 2) {
    const sample = pcm.readInt16LE(offset);
    sum += sample * sample;
  }
  return Math.min(1, Math.sqrt(sum / samples) / 32768);
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

void boot().then(
  (active) => {
    runtime = active;
    for (const message of pending.splice(0)) dispatch(active, message);
    if (stdinClosedEarly && !shuttingDown) void shutdown(active);
  },
  (error: unknown) => {
    diag(`boot failed: ${errorMessage(error)}`);
    fatal(`boot failed: ${errorMessage(error)}`);
  },
);
