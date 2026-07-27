#!/usr/bin/env node
/**
 * Exec entrypoint + CLI — voice-first.
 *
 *   exec (voice)         tap-to-talk voice loop over the kernel (Ink orb UI)
 *   exec setup           preference wizard (models → voice)
 *   exec doctor          environment health check (Exec API, engine, models, node)
 *   exec replay <file>   narrate a recorded stream-json file offline (no mic)
 *   exec demo            synthetic loop, no deps, no keys
 *
 * Voice flags: --brain {anthropic,openai} --brain-model <id> --pick
 *   --approval-mode {plan,assisted,auto,manual} --lock --cwd
 */

import React from 'react';
import { loadRepoDotenv } from './env.js';
import {
  applyEnv,
  loadConfig,
  loadPersisted,
  saveConfig,
  resolveBrainModel,
  resolvedTracePath,
  voiceConfig,
  type NarrationProvider,
  type NarratorKind,
  type Verbosity,
  type BrainKind,
  type ApprovalMode,
  type VoxConfig,
} from './config.js';
import { EnvironmentAccessTokenSource, HostedInferenceClient } from './inference/client.js';
import { HostedCompletionProvider } from './inference/hostedCompletionProvider.js';
import {
  type CanonicalEvent,
  makeEvent,
  SeqCounter,
  assistantText,
  newSessionId,
  reasoning,
  toolCall,
  toolResult,
} from './core/events.js';
import { TraceLogger } from './core/traceLogger.js';
import type { NarrationTurn } from './core/traceLogger.js';
import { ExecmClient } from './memory/execmClient.js';
import type { MemoryClient } from './memory/MemoryClient.js';
import { join } from 'node:path';
import { CONFIG_DIR } from './config.js';

// --- arg parsing ----------------------------------------------------------
function parseArgs(argv: string[], cfg: VoxConfig): { cmd: string; rest: string[] } {
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case '--cwd':
        cfg.cwd = argv[++i];
        break;
      case '--brain':
        cfg.brain = argv[++i] as BrainKind;
        break;
      case '--narrator':
        cfg.narrator = argv[++i] as NarratorKind;
        break;
      case '--provider':
        cfg.narrationProvider = argv[++i] as NarrationProvider;
        break;
      case '--model':
        cfg.narrationModel = argv[++i];
        break;
      case '--brain-model':
        cfg.brainModel = argv[++i];
        break;
      case '--approval-mode':
        cfg.approvalMode = argv[++i] as ApprovalMode;
        break;
      case '--stt':
        cfg.stt = argv[++i] as VoxConfig['stt'];
        break;
      case '--tts':
        cfg.tts = argv[++i] as VoxConfig['tts'];
        break;
      case '--lock':
        cfg.lockMode = true;
        break;
      case '--verbosity':
        cfg.verbosity = argv[++i] as Verbosity;
        break;
      case '--trace':
        cfg.tracePath = argv[++i];
        break;
      default:
        positional.push(a);
    }
  }
  const cmd = positional.shift() ?? 'voice';
  return { cmd, rest: positional };
}

/** Render the onboarding wizard; resolves with the finalized config. */
async function runSetup(cfg: VoxConfig): Promise<VoxConfig> {
  const { render } = await import('ink');
  const { Setup } = await import('./onboarding/Setup.js');
  let out = cfg;
  const { waitUntilExit, unmount } = render(
    <Setup
      cfg={cfg}
      onComplete={(next) => {
        out = next;
        setTimeout(() => unmount(), 50);
      }}
    />,
  );
  await waitUntilExit();
  return out;
}

function buildLogger(cfg: VoxConfig, sessionId: string): TraceLogger {
  return new TraceLogger(resolvedTracePath(cfg), {
    sessionId,
    brain: cfg.brain,
    voiceConfig: voiceConfig(cfg),
  });
}

function printNarration(nt: NarrationTurn): void {
  process.stdout.write(`🗣  (${nt.verbosity}, div=${nt.divergence.toFixed(1)}) ${nt.text}\n`);
}

// --- synthetic event stream for demo --------------------------------------
function synthetic(sessionId: string): CanonicalEvent[] {
  const seq = new SeqCounter();
  const ev = (type: any, payload: any, phase: any = 'confirmed'): CanonicalEvent =>
    makeEvent({ type, payload, sessionId, turnId: 1, seq: seq.next(), brain: 'synthetic', phase });
  return [
    ev('turn_start', {}),
    ev('reasoning', reasoning('user wants the failing auth test fixed'), 'intent'),
    ev('tool_call', toolCall('bash', { command: 'pytest -k auth' }, 't1'), 'intent'),
    ev('tool_result', toolResult('t1', true, '3 failed, token-expiry')),
    ev('reasoning', reasoning('expiry check uses < not <=; fix the boundary'), 'intent'),
    ev('tool_call', toolCall('edit_file', { path: 'auth.py' }, 't2'), 'intent'),
    ev('tool_result', toolResult('t2', true, '1 line changed')),
    ev('assistant_text', assistantText('Fixed the token-expiry boundary; tests pass.')),
    ev('turn_end', {}),
  ];
}

// --- interactive brain/model picker (Ink) --------------------------------

/** Render the Ink BrainPicker; resolves with the chosen brain + model. */
async function renderBrainPicker(cfg: VoxConfig): Promise<VoxConfig> {
  const { render } = await import('ink');
  const { BrainPicker } = await import('./cli/launcher/BrainPicker.js');
  let picked = cfg;
  const { waitUntilExit, unmount } = render(
    <BrainPicker
      onBack={() => {
        setTimeout(() => unmount(), 10);
      }}
      onSelect={(sel) => {
        cfg.brain = sel.brain;
        cfg.brainModel = sel.model;
        picked = cfg;
        setTimeout(() => unmount(), 10);
      }}
    />,
  );
  await waitUntilExit();
  return picked;
}

/** Provider credentials are server-side. Preserve the remembered preference;
 * `--pick` explicitly reopens the model picker. */
async function resolveBrain(cfg: VoxConfig): Promise<VoxConfig> {
  const remembered = loadPersisted().brain;
  if (!process.argv.includes('--brain') && remembered) cfg.brain = remembered;
  if (process.argv.includes('--pick') && process.stdin.isTTY) {
    const picked = await renderBrainPicker(cfg);
    saveConfig(picked);
    return picked;
  }
  cfg.brainModel = resolveBrainModel(cfg);
  return cfg;
}

// --- commands -------------------------------------------------------------

async function cmdDemo(cfg: VoxConfig): Promise<void> {
  const { runReplay } = await import('./core/replayRunner.js');
  const sid = newSessionId();
  const logger = buildLogger(cfg, sid);
  await runReplay(cfg, logger, synthetic(sid), 'find the failing test and fix it', 0.05, {
    onNarration: printNarration,
  });
  process.stdout.write(`\n✓ wrote NarrateBench record → ${resolvedTracePath(cfg)}\n`);
}

async function cmdReplay(cfg: VoxConfig, file: string, utterance: string): Promise<void> {
  const { loadStreamJsonEvents } = await import('./core/streamJson.js');
  const { runReplay } = await import('./core/replayRunner.js');
  const sid = newSessionId();
  const events = loadStreamJsonEvents(file, sid);
  const logger = buildLogger(cfg, sid);
  const inferenceClient = new HostedInferenceClient({
    baseURL: process.env.EXEC_API_BASE_URL ?? 'http://127.0.0.1:8080',
    tokens: new EnvironmentAccessTokenSource(),
  });
  await runReplay(cfg, logger, events, utterance, 0, {
    onNarration: printNarration,
    hostedNarrationProvider: new HostedCompletionProvider(cfg.narrationProvider, inferenceClient),
  });
  process.stdout.write(`\n✓ wrote NarrateBench record → ${resolvedTracePath(cfg)}\n`);
}

async function cmdVoice(cfg: VoxConfig): Promise<void> {
  cfg.voice = true;
  cfg = await resolveBrain(cfg);

  const { render } = await import('ink');
  const { App } = await import('./cli/app.js');
  const { VoxSession } = await import('./core/voxSession.js');
  const { SessionRegistry } = await import('./sidecar/sessionRegistry.js');
  const { createVoiceStack } = await import('./voice/factory.js');
  const { EngineClient } = await import('./audio/engineClient.js');
  const { DialogueController } = await import('./voice/dialogue.js');
  const { ensureModels } = await import('./audio/models.js');

  // Perception models (Silero VAD + Smart Turn) — cached in ~/.exec/models,
  // downloaded on first run. Missing models are not fatal: the engine keeps
  // running (push-to-talk works), only handsfree endpointing is degraded.
  let models: { sileroModel: string; smartTurnModel: string } | null = null;
  try {
    models = await ensureModels();
  } catch (err) {
    process.stdout.write(
      `⚠ perception models unavailable (${err instanceof Error ? err.message : String(err)})\n` +
        '  Voice continues; handsfree turn detection is off until they download.\n',
    );
  }

  let backToModel: boolean;
  do {
    backToModel = false;
    const sid = newSessionId();
    const logger = buildLogger(cfg, sid);
    const inferenceClient = new HostedInferenceClient({
      baseURL: process.env.EXEC_API_BASE_URL ?? 'http://127.0.0.1:8080',
      tokens: new EnvironmentAccessTokenSource(),
    });
    const providers = [
      new HostedCompletionProvider('anthropic', inferenceClient),
      new HostedCompletionProvider('openai', inferenceClient),
    ];
    const { stt, tts, playFormat } = createVoiceStack(cfg, inferenceClient);

    // One engine per session loop: EngineClient.stop() is final, and the
    // back-to-model path re-enters this loop with a fresh session anyway.
    const engine = new EngineClient();
    // Perception tunables + model paths ride the config channel; the client
    // stores them and re-sends after every (re)spawn, so this is safe before
    // start().
    engine.config({
      ...(models
        ? { silero_model: models.sileroModel, smart_turn_model: models.smartTurnModel }
        : {}),
      vad_confidence: cfg.sileroVadConfidence,
      vad_start_ms: cfg.sileroVadStartMs,
      vad_stop_ms: cfg.sileroVadStopMs,
      semantic_silence_ms: cfg.smartTurnSilenceMs,
      fallback_ms: cfg.smartTurnFallbackMs,
      pre_speech_ms: cfg.smartTurnPreSpeechMs,
    });

    let memory: MemoryClient | undefined;
    if (cfg.memoryEnabled) {
      const execm = new ExecmClient({
        dataDir: join(CONFIG_DIR, 'memory'),
        devPlaintext: cfg.memoryDevPlaintext,
      });
      try {
        await execm.start();
        try {
          await execm.indexWorkspace(cfg.cwd, cfg.cwd);
        } catch (error) {
          process.stderr.write(`⚠ memory code index unavailable (${error instanceof Error ? error.message : String(error)}); memory notes remain available\n`);
        }
        memory = execm;
      } catch (error) {
        process.stderr.write(`⚠ local memory unavailable (${error instanceof Error ? error.message : String(error)}); continuing without memory\n`);
      }
    }

    const voice = new DialogueController(engine, stt, tts, {
      playFormat,
      prerollMs: cfg.lockPrerollMs,
      playbackBargeInSustainMs: cfg.playbackBargeInSustainMs,
      playbackBargeInMinRms: cfg.playbackBargeInMinRms,
      playbackBargeInMaxEchoCorrelation: cfg.playbackBargeInMaxEchoCorrelation,
      onPartialTranscript: (partial) => voice.orch?.onStablePartial?.(partial),
    });
    await voice.start(); // never throws — degrades to keyboard-only mode
    if (!voice.micAvailable) {
      // Shown before Ink takes over the screen (and again in scrollback after
      // quit): the session still works, just without audio.
      process.stdout.write(
        `\n⚠ voice engine unavailable — ${voice.audioError ?? 'unknown error'}\n` +
          '  Exec continues in keyboard-only mode (no mic, no speech).\n' +
          '  Build the engine with: make engine from the repo root\n\n',
      );
      await new Promise((resolve) => setTimeout(resolve, 1500)); // let it be read
    }

    // The CLI remains a single conversation, but uses the same lifecycle seam
    // as desktop: one registry, one opened session, one focused voice target.
    const registry = new SessionRegistry(
      (input) => new VoxSession(
        { ...cfg, cwd: input.cwd },
        logger,
        { onNarration: (nt, opts) => voice.speak(nt, opts) },
        memory,
        providers,
        input.sessionId,
      ),
      1,
      () => {},
      (focused) => { voice.orch = focused; },
    );
    const session = await registry.open({ sessionId: sid, cwd: cfg.cwd, title: 'CLI' });
    registry.focus(sid);
    if (cfg.lockMode) voice.startLock();

    const { waitUntilExit } = render(
      <App
        orch={session}
        voice={voice}
        onBackToModel={() => {
          backToModel = true;
        }}
      />,
    );
    await waitUntilExit();
    voice.stopLock();
    voice.stop();
    await registry.stopAll();

    if (backToModel) {
      cfg = await renderBrainPicker(cfg);
      saveConfig(cfg);
    }
  } while (backToModel);
}

async function cmdSetup(cfg: VoxConfig): Promise<void> {
  await runSetup(cfg);
  process.stdout.write('\n✓ preferences saved → ~/.exec/config.json\n');
}

async function cmdDoctor(cfg: VoxConfig): Promise<void> {
  const { runDoctor } = await import('./cli/doctor.js');
  const healthy = await runDoctor(cfg, (line) => process.stdout.write(line + '\n'));
  process.exit(healthy ? 0 : 1);
}

// --- main -----------------------------------------------------------------
async function main(): Promise<void> {
  loadRepoDotenv();
  const cfg = loadConfig(); // defaults ← ~/.exec/config.json
  applyEnv(cfg); // env overlays
  const { cmd, rest } = parseArgs(process.argv.slice(2), cfg); // flags win

  switch (cmd) {
    case 'setup':
      await cmdSetup(cfg);
      break;
    case 'doctor':
      await cmdDoctor(cfg);
      break;
    case 'demo':
      await cmdDemo(cfg);
      break;
    case 'replay':
      await cmdReplay(cfg, rest[0], rest[1] ?? '(replayed turn)');
      break;
    case 'voice':
      await cmdVoice(cfg); // brain resolve + onboarding handled inside
      break;
    default:
      process.stderr.write(`unknown command: ${cmd} (try: exec, exec setup, exec doctor, exec demo)\n`);
      process.exit(1);
  }
}

main().catch((err) => {
  process.stderr.write(String(err?.stack ?? err) + '\n');
  process.exit(1);
});
