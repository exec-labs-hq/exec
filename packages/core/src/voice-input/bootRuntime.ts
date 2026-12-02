/** Engine startup/device subscriptions, independent of live-call composition. */
import { spawn as nodeSpawn } from 'node:child_process';
import { EngineClient } from '../audio/engineClient.js';
import { ensureModels } from '../audio/models.js';
import { applyEnv, loadConfig } from '../config.js';
import { loadRepoDotenv } from '../env.js';
import { createGeminiVoiceAdapter } from '../voice/provider.js';
import { EngineSubstrate } from '../voice/realtime/engineSubstrate.js';
import { noiseReductionForOutputDevice, type NoiseReduction } from '../voice/realtime/sessionConfig.js';
import type { VoxAccessTokenHolder } from './accessToken.js';
import type { Runtime } from './hostTypes.js';
import { resolveVoiceApiBaseUrl } from './ossEndpoint.js';
import { VOICE_INPUT_PROTOCOL_VERSION, type VoiceInputToHost } from './protocol.js';

interface BootPorts {
  accessToken: VoxAccessTokenHolder;
  send(message: VoiceInputToHost): void;
  diag(message: string): void;
  running(): boolean;
  isShuttingDown(): boolean;
  spokenReplies(): boolean;
  onNoiseReduction(next: NoiseReduction): void;
  applyCaptureGate(active: Runtime, publish: boolean): void;
  publishSnapshot(): void;
  checkCaptureLimit?(): void;
  onSpeechStart(): void;
  /** The engine heard the wake phrase, or could not run its models. */
  onWake?(confidence?: number): void;
  onWakeFailed?(): void;
  onEngineUnavailable?(): void;
}

const errorMessage = (error: unknown): string => error instanceof Error ? error.message : String(error);

export async function createHostRuntime(ports: BootPorts): Promise<Runtime> {
  loadRepoDotenv();
  const cfg = applyEnv(loadConfig());
  const engine = new EngineClient({
    ...(process.env.EXEC_AUDIO_ENGINE_LOOPBACK === '1' ? { args: ['--loopback'] } : {}),
    spawnFn: (command, args) => nodeSpawn(command, args, {
      stdio: ['pipe', 'pipe', 'ignore'],
      env: { ...process.env, EXEC_OPT_CAPTURE_PARK: process.env.EXEC_OPT_CAPTURE_PARK ?? '1' },
    }),
  });
  let noiseReduction: NoiseReduction = 'near_field';
  const engineUnsubscribers: Array<() => void> = [];
  engineUnsubscribers.push(engine.onDevices(({ output }) => {
    const next = noiseReductionForOutputDevice(output);
    if (next === noiseReduction) return;
    noiseReduction = next;
    ports.onNoiseReduction(next);
  }));
  engineUnsubscribers.push(engine.onError((error) => {
    ports.diag(`audio engine: ${error.message}`);
    if (!engine.available) ports.onEngineUnavailable?.();
  }));
  engine.config({
    vad_confidence: cfg.sileroVadConfidence,
    vad_start_ms: cfg.sileroVadStartMs,
    vad_stop_ms: cfg.sileroVadStopMs,
    fallback_ms: cfg.turnFallbackMs,
    pre_speech_ms: cfg.turnPreSpeechMs,
  });

  let lastLevelAt = 0;
  engineUnsubscribers.push(engine.onFrame((pcm) => {
    if (ports.isShuttingDown() || !ports.running()) return;
    ports.checkCaptureLimit?.();
    const now = Date.now();
    if (now - lastLevelAt < 33) return;
    lastLevelAt = now;
    ports.send({ t: 'level', v: frameRms(pcm) });
  }));

  const resolveApiBaseUrl = () => resolveVoiceApiBaseUrl(process.env);
  const ensureEngineStarted = createLazyEngineStarter(engine, ports, (ok) => { active.engineOk = ok; });
  const active: Runtime = {
    cfg,
    get apiBaseUrl(): string {
      return resolveVoiceApiBaseUrl(process.env);
    },
    resolveApiBaseUrl,
    engine,
    substrate: new EngineSubstrate(engine, 'pcm24k', ensureEngineStarted),
    voiceAdapter: createGeminiVoiceAdapter({
      apiBaseUrl: resolveApiBaseUrl,
      accessToken: () => ports.accessToken.require(30),
    }),
    engineOk: engine.available,
    noiseReduction,
    ensureEngineStarted,
    unsubscribeEngineEvents: () => {
      for (const unsubscribe of engineUnsubscribers.splice(0)) unsubscribe();
    },
  };
  engineUnsubscribers.push(active.substrate.onSpeechStart(() => ports.onSpeechStart()));
  engineUnsubscribers.push(engine.onEvent((event) => {
    if (event.kind === 'wake') ports.onWake?.(event.confidence);
    else if (event.kind === 'wake_failed') ports.onWakeFailed?.();
  }));
  ports.applyCaptureGate(active, false);
  ports.send({
    t: 'ready',
    v: VOICE_INPUT_PROTOCOL_VERSION,
    voice_ok: ports.accessToken.get(0) !== null,
    engine_ok: active.engineOk,
    realtime_model: cfg.realtimeModel,
  });
  ports.publishSnapshot();

  void ensureModels().then(
    (models) => {
      if (!ports.isShuttingDown()) active.engine.config({ silero_model: models.sileroModel, ship_all: ports.spokenReplies() });
    },
    (error: unknown) => ports.diag(`voice perception model unavailable (${errorMessage(error)})`),
  );
  return active;
}

function createLazyEngineStarter(
  engine: EngineClient,
  ports: Pick<BootPorts, 'diag' | 'isShuttingDown' | 'onEngineUnavailable'>,
  setOk: (ok: boolean) => void,
): () => Promise<boolean> {
  let starting: Promise<boolean> | null = null;
  return () => {
    if (ports.isShuttingDown() || !engine.available) {
      setOk(false);
      return Promise.resolve(false);
    }
    if (starting) return starting;
    const attempt = engine.start().then(
      () => {
        setOk(true);
        return true;
      },
      (error: unknown) => {
        starting = null;
        setOk(false);
        ports.diag(`audio engine unavailable (${errorMessage(error)})`);
        ports.onEngineUnavailable?.();
        return false;
      },
    );
    starting = attempt;
    return attempt;
  };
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
