/**
 * The plain dictation session: the person's words are transcribed and typed into the open chat.
 *
 * Kept apart from the process entry so the entry holds only the shared call state. Every message
 * it sends carries the chat it was started for, and a transcript is dropped if the person has
 * since moved to another chat (`isTarget`).
 */

import type { VoxConfig } from '../config.js';
import { VOICE_LEDGER_PROVIDER, type VoiceProviderAdapter } from '../voice/provider.js';
import type { EngineSubstrate } from '../voice/realtime/engineSubstrate.js';
import type { RealtimeSocketFactory } from '../voice/realtime/socket.js';
import { resolveTranscriptionLanguage, type NoiseReduction } from '../voice/realtime/sessionConfig.js';
import type { VoiceInputToHost } from './protocol.js';
import { buildVoiceTaskInputPrompt } from './prompt.js';
import { LAZY_DICTATION, lifecycleSwitchEnabled } from '../lifecycleSwitch.js';
import { LazyDictationSession, type DictationSession } from './lazyDictationBuffer.js';
import { VoiceInputSession } from './session.js';

export interface DictationArgs {
  substrate: EngineSubstrate;
  voiceAdapter: VoiceProviderAdapter;
  cfg: VoxConfig;
  noiseReduction: NoiseReduction;
  model: string;
  voice?: string;
  target: string;
  /** Still the chat the person is on. */
  isTarget(): boolean;
  send(message: VoiceInputToHost): void;
  publishUnavailable(): void;
  newId(): string;
  socketFactory?: RealtimeSocketFactory;
  muted?: boolean;
  /** Overrides `EXEC_OPT_LAZY_DICTATION`; tests only. */
  lazy?: boolean;
}

/** Eager by default; `EXEC_OPT_LAZY_DICTATION=1` dials only when the person first dictates. */
export function createDictationSession(args: DictationArgs): DictationSession {
  const makeSession = () => createEagerSession(args);
  if (!(args.lazy ?? lifecycleSwitchEnabled(LAZY_DICTATION))) return makeSession();
  return new LazyDictationSession({
    substrate: args.substrate,
    makeSession,
    onUnavailable: args.publishUnavailable,
    ...(args.muted === undefined ? {} : { muted: args.muted }),
  });
}

function createEagerSession(args: DictationArgs): VoiceInputSession {
  const { send, target } = args;
  return new VoiceInputSession({
    substrate: args.substrate,
    voiceAdapter: args.voiceAdapter,
    config: {
      model: args.model,
      voice: args.voice ?? args.cfg.realtimeVoice,
      turnDetection: args.cfg.turnDetection,
      noiseReduction: args.noiseReduction,
      instructions: buildVoiceTaskInputPrompt(resolveTranscriptionLanguage()),
      transcriptionLanguage: resolveTranscriptionLanguage(),
      surface: 'console',
    },
    onSessionStarted: (record) =>
      send({
        t: 'realtime_session_started',
        conversation_id: target,
        realtime_session_id: record.id,
        ...(record.authGeneration === undefined ? {} : { auth_generation: record.authGeneration }),
        ...(record.predecessorId ? { predecessor_id: record.predecessorId } : {}),
        provider: record.provider,
        model: record.model,
        voice: record.voice,
        surface: record.surface,
        started_at: record.startedAt,
      }),
    onSessionEnded: (id, reason) =>
      send({ t: 'realtime_session_ended', realtime_session_id: id, reason, ended_at: Date.now() }),
    onTranscript: (record) => {
      if (!args.isTarget()) return;
      send({
        t: 'realtime_transcript',
        conversation_id: target,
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
        request_id: `${record.realtimeSessionId}:${record.requestId}`,
        provider: VOICE_LEDGER_PROVIDER,
        model: record.model,
        input_tokens: record.inputTokens,
        output_tokens: record.outputTokens,
        cached_read_tokens: record.cachedReadTokens,
        audio_input_tokens: record.audioInputTokens,
        audio_output_tokens: record.audioOutputTokens,
        total_tokens: record.totalTokens,
        ...(record.audioInputMs === undefined ? {} : { audio_input_ms: record.audioInputMs }),
        created_at: record.createdAt,
      }),
    onUnavailable: args.publishUnavailable,
    newId: args.newId,
    ...(args.socketFactory ? { socketFactory: args.socketFactory } : {}),
    ...(args.muted === undefined ? {} : { muted: args.muted }),
  });
}
