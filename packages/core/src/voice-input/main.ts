/**
 * Voice Input Host.
 *
 * This is the retained microphone process after the Exec-authored coding
 * runtime was retired.  It owns only audio capture, realtime transcription,
 * and microphone privacy.
 *
 * A final transcript is emitted to the desktop.  The desktop sends that exact
 * text through the already selected Harness Host session.  This process never
 * selects a harness or model, runs a coding turn, invokes a coding tool, or
 * produces an assistant coding response.
 *
 * With spoken replies on, the same holds: a request the voice model hands off is
 * emitted like a transcript, and the desktop reports the agent's outcome back so it
 * can be spoken.  The voice only says what the agent reported.
 *
 * Its wire contract accepts no coding command, model selection, or native
 * harness action.
 */

import { randomUUID } from 'node:crypto';
import { configureProcessDiagnostics, DiagnosticRecorder } from '../diagnostics/recorder.js';
import { closeProcessLogger, createProcessLogger } from '../logging/index.js';
import { encodeVoiceInputMessage, type HostToVoiceInput, type VoiceInputToHost } from './protocol.js';
import { VoxAccessTokenHolder } from './accessToken.js';
import { createDictationSession } from './dictationSession.js';
import { createLazyDictation } from './dictationHost.js';
import { resolveBinding } from './binding.js';
import { createLiveBinding, movesCallInPlace } from './liveBinding.js';
import { snapshotState } from './snapshotState.js';
import { createHostRuntime } from './bootRuntime.js';
import { dispatchVoiceCommand } from './hostCommands.js';
import { attachHostInput } from './hostInput.js';
import { activateLiveInput } from './liveActivation.js';
import { retireAuthentication } from './hostAuthentication.js';
import { VoiceCaptureGate } from './captureGate.js';
import { TalkKeys } from './talkKeys.js';
import { WakeListening } from './wakeListening.js';
import { ensureWakeModels, wakeSupported } from '../audio/wakeModels.js';
import { classifyDictationFailure, VOICE_DEFAULT_UNAVAILABLE, VOICE_MIC_UNAVAILABLE, VoiceFailureLatch } from './failureState.js';
import { flushVoiceMetrics, recordVoiceFailure } from './voiceMetrics.js';
import type { Runtime, VoiceBinding, VoiceHostState } from './hostTypes.js';

let runtime: Runtime | null = null;
const failure = new VoiceFailureLatch();
const state: VoiceHostState = {
  voiceSession: null, liveInput: null, liveSpeaking: false, liveThinking: false, liveCallUp: false,
  captureWasOpen: false, voiceBinding: null, voiceSessionGeneration: 0,
  pttHeld: false, handsfreeLocked: false, voiceMuted: false, dictating: false, shuttingDown: false,
};
const diagnostics = DiagnosticRecorder.fromEnvironment('exec.voice-input', 'core');
configureProcessDiagnostics(diagnostics);
const log = createProcessLogger('voice-input');
log.info('voice input host starting', { pid: process.pid });
const closeAll = (): Promise<unknown> => { flushVoiceMetrics(); return Promise.all([diagnostics.close(), closeProcessLogger()]); };

function send(message: VoiceInputToHost, onFlushed?: () => void): void {
  process.stdout.write(encodeVoiceInputMessage(message), onFlushed);
}

function diag(message: string): void {
  log.info(message);
}

function fatal(message: string, code = 'fatal'): void {
  if (state.shuttingDown) return;
  state.shuttingDown = true;
  log.error('voice input fatal failure', { code });
  send({ t: 'fatal', message }, () => void closeAll().finally(() => process.exit(1)));
  setTimeout(() => void closeAll().finally(() => process.exit(1)), 2000).unref();
}

process.on('uncaughtException', (error) => {
  log.error('uncaughtException', { code: 'uncaught_exception', kind: 'uncaughtException', error });
  fatal('Voice input stopped unexpectedly.', 'uncaught_exception');
});

process.on('unhandledRejection', (reason) => {
  const error = reason instanceof Error ? reason : new Error(String(reason));
  log.error('unhandledRejection', { code: 'unhandled_rejection', kind: 'unhandledRejection', error });
  fatal('Voice input stopped unexpectedly.', 'unhandled_rejection');
});

const accessToken = new VoxAccessTokenHolder((minValiditySeconds, observedGeneration) => {
  send({
    t: 'auth_token_required',
    min_validity_seconds: minValiditySeconds,
    observed_generation: observedGeneration,
  });
});
const captureGate = new VoiceCaptureGate(state, publishSnapshot);
const talkKeys = new TalkKeys(state, {
  applyCaptureGate: () => { if (runtime) applyCaptureGate(runtime); },
  watchSpeech: (on) => { if (on) void runtime?.ensureEngineStarted(); runtime?.engine.config({ watch_speech: on }); },
  unheard: () => send({ t: 'unheard_speech' }),
  publish: () => publishSnapshot(),
});

const wake = new WakeListening({
  engine: () => runtime?.engine ?? null,
  ensureEngineStarted: () => runtime?.ensureEngineStarted() ?? Promise.resolve(false),
  supported: () => wakeSupported(), provision: () => ensureWakeModels(),
  signedIn: () => accessToken.generation() > 0,
  busy: () => state.liveCallUp || state.pttHeld || state.handsfreeLocked || talkKeys.isArming || (state.voiceSession !== null && captureGate.open),
  report: (state) => send({ t: 'wake_status', state }), onWake: () => send({ t: 'wake_detected' }), diag,
});

const input = attachHostInput({ accessToken, getRuntime: () => runtime, dispatch, shutdown, fatal, diag,
  onAuthChanged: () => wake.sync(),
  clearAuthentication: () => { failure.clear(); captureGate.dispose(); dictation.dispose(); return retireAuthentication(state, runtime, publishSnapshot); },
});

const dictation = createLazyDictation({
  token: async (minValiditySeconds) => (await accessToken.require(minValiditySeconds)).token,
  mic: (active, open) => { state.dictating = open; applyCaptureGate(active); return active.engineOk; },
  send, log: diag,
});

function dispatch(active: Runtime, message: HostToVoiceInput): void {
  dispatchVoiceCommand(state, active, message, {
    bindConversation, clearBinding, applyCaptureGate, clearFailure: () => failure.clear(), shutdown, send, diag, talkKeys, wake,
    dictation: dictation.get(active),
  });
}

function failVoice(message: string): void {
  recordVoiceFailure(message);
  failure.trip(message, state, runtime, {
    resetTalkKeys: () => talkKeys.reset(),
    applyCaptureGate: (active, publish) => applyCaptureGate(active, publish),
    disposeCaptureGate: () => captureGate.dispose(),
    publishSnapshot,
  });
}

function applyCaptureGate(active: Runtime, publish = true): void {
  captureGate.apply(active, publish);
}

async function bindConversation(
  active: Runtime,
  conversationId: string | null,
  requestedModel?: string,
  requestedVoice?: string,
  spokenReplies?: boolean,
  forceRestart = false,
): Promise<void> {
  if (state.shuttingDown) return;
  failure.clear();
  const previous = state.voiceBinding;
  const binding = resolveBinding(
    previous,
    { conversationId, model: requestedModel, voice: requestedVoice, spokenReplies },
    { model: active.cfg.realtimeModel, voice: active.cfg.realtimeVoice },
  );
  // Moving to another chat, or to none, while a spoken call is up must not hang up on the person.
  // Only the chat the call is recorded against changes; the call, its voice and its settings stay.
  const sameLiveSettings = state.liveInput !== null && previous !== null
    && previous.spokenReplies && binding.spokenReplies
    && previous.model === binding.model && previous.voice === binding.voice;
  if (!forceRestart && (movesCallInPlace(state.liveInput !== null, previous, binding) || sameLiveSettings)) {
    state.voiceBinding = binding;
    diag('moved the call to another chat without hanging up');
    publishSnapshot();
    return;
  }
  state.voiceBinding = binding;
  applyCaptureGate(active, false);
  log.info('bound a conversation', { spoken_replies: binding.spokenReplies });
  const generation = ++state.voiceSessionGeneration;
  const oldSession = state.voiceSession;
  state.voiceSession = null;
  await oldSession?.stop();
  await stopLive();
  if (state.shuttingDown || generation !== state.voiceSessionGeneration) { publishSnapshot(); return; }
  if (!active.engineOk) { recordVoiceFailure(VOICE_MIC_UNAVAILABLE); publishSnapshot(VOICE_MIC_UNAVAILABLE); return; }
  // Spoken replies need every frame, not only detected speech; dictation keeps the speech gate.
  active.engine.config({ ship_all: binding.spokenReplies });
  if (binding.spokenReplies) {
    startLive(active, binding);
    publishSnapshot();
    return;
  }
  // Dictation types into a chat. With no chat there is nowhere to put the words, so stay quiet.
  const dictationTarget = binding.conversationId;
  if (dictationTarget === null) {
    publishSnapshot();
    return;
  }

  const next = createDictationSession({
    substrate: active.substrate, voiceAdapter: active.voiceAdapter, cfg: active.cfg,
    noiseReduction: active.noiseReduction, model: binding.model, voice: binding.voice,
    target: dictationTarget, isTarget: () => state.voiceBinding?.conversationId === dictationTarget,
    send, publishUnavailable: () => failVoice(classifyDictationFailure()),
    newId: randomUUID, muted: state.voiceMuted,
  });
  state.voiceSession = next;
  try { await next.start(); publishSnapshot(); }
  catch (error) {
    if (state.voiceSession === next) state.voiceSession = null;
    log.warn('voice input unavailable', { code: 'dictation_start_failed', phase: 'dictation_start', error });
    failVoice(classifyDictationFailure(error));
  }
}

/** Begin the spoken conversation for a binding. It dials only when the person starts talking. */
function startLive(active: Runtime, binding: VoiceBinding): void {
  const live = createLiveBinding({
    conversationId: () => state.voiceBinding?.conversationId ?? null,
    voice: binding.voice, substrate: active.substrate, apiBaseUrl: () => active.apiBaseUrl,
    accessToken: () => accessToken.require(30), voiceAdapter: active.voiceAdapter,
    send, newId: randomUUID, log: diag,
    onSpeaking: (speaking) => { state.liveSpeaking = speaking; publishSnapshot(failure.active); },
    onThinking: (thinking) => { state.liveThinking = thinking; publishSnapshot(failure.active); },
    onCall: (up) => { state.liveCallUp = up; if (up) failure.clear(); else state.liveThinking = false; publishSnapshot(failure.active); },
    onUnavailable: (reason) => failVoice(reason ?? VOICE_DEFAULT_UNAVAILABLE),
  });
  state.liveInput = live;
  activateLiveInput(live, captureGate.open, state.pttHeld);
}

async function stopLive(): Promise<void> {
  talkKeys.reset();
  const live = state.liveInput;
  state.liveInput = null;
  state.liveSpeaking = false;
  state.liveThinking = false;
  state.liveCallUp = false;
  await live?.stop();
}

async function clearBinding(active: Runtime): Promise<void> {
  failure.clear(); state.voiceBinding = null; state.voiceSessionGeneration += 1;
  const session = state.voiceSession; state.voiceSession = null;
  await session?.stop(); await stopLive();
  state.pttHeld = false; state.handsfreeLocked = false; applyCaptureGate(active);
}

function publishSnapshot(error: string | null = failure.active): void {
  const binding = state.voiceBinding;
  const snapshot = snapshotState({
    handsfreeLocked: state.handsfreeLocked, held: state.pttHeld, arming: talkKeys.isArming,
    muted: state.voiceMuted, speaking: state.liveSpeaking, thinking: state.liveThinking, callUp: state.liveCallUp,
  });
  send({
    t: 'voice_snapshot', ...(binding?.conversationId ? { conversation_id: binding.conversationId } : {}),
    state: error ? 'error' : snapshot, muted: state.voiceMuted, hands_free: state.handsfreeLocked, ...(error ? { error } : {}),
  });
  wake.sync();
}

async function boot(): Promise<Runtime> {
  return createHostRuntime({
    accessToken, send, diag, applyCaptureGate, publishSnapshot,
    onEngineUnavailable: () => { wake.failed('the audio engine stopped'); failVoice(VOICE_MIC_UNAVAILABLE); },
    checkCaptureLimit: () => captureGate.check(), onSpeechStart: () => talkKeys.heardSpeech(),
    onWake: (score) => wake.heard(score), onWakeFailed: () => wake.failed('the models could not run'),
    running: () => runtime !== null, isShuttingDown: () => state.shuttingDown,
    spokenReplies: () => state.voiceBinding?.spokenReplies ?? false,
    onNoiseReduction: (next) => { if (runtime) { runtime.noiseReduction = next; if (state.voiceBinding) void bindConversation(runtime, state.voiceBinding.conversationId); } },
  });
}

async function shutdown(active: Runtime): Promise<void> {
  if (state.shuttingDown) return;
  state.shuttingDown = true;
  captureGate.dispose();
  dictation.dispose();
  talkKeys.reset();
  const hardExit = setTimeout(() => { void closeAll().finally(() => process.exit(0)); }, 4000);
  hardExit.unref();
  try {
    await state.voiceSession?.stop();
    state.voiceSession = null;
    await stopLive();
    active.unsubscribeEngineEvents();
    await active.engine.stop();
  } catch (error) {
    log.warn('shutdown error', { error });
  }
  log.info('voice input host stopped');
  await closeAll();
  clearTimeout(hardExit);
  process.exit(0);
}

void boot().then(
  (active) => {
    runtime = active;
    wake.sync();
    input.ready(active);
  },
  (error: unknown) => {
    log.error('voice input boot failed', { code: 'boot_failed', phase: 'boot', error });
    fatal('Voice input could not start.', 'boot_failed');
  },
);
