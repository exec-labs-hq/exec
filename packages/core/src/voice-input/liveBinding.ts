/**
 * Connects the spoken conversation to the voice host's wire protocol.
 *
 * Why: `main.ts` owns the process (stdin, the audio engine, the capture gate) and is already large.
 * Everything specific to spoken replies lives here, so the host only decides when to create one.
 * How it fits: `bindConversation` in `main.ts` calls `createLiveBinding` when the desktop asks for
 * spoken replies; the returned object is driven by the capture gate and by `delegation_update`.
 */

import type { AudioSubstrate } from '../voice/realtime/audioSubstrate.js';
import type { RealtimeSocketFactory } from '../voice/realtime/socket.js';
import type { LiveVoiceInput } from '../voice/live/LiveVoiceInput.js';
import {
  createGeminiVoiceAdapter,
  relayUrl,
  VOICE_LEDGER_PROVIDER,
  VOICE_MODEL,
  type VoiceProviderAdapter,
} from '../voice/provider.js';
import type { VoiceInputToHost } from './protocol.js';

/** Provider and model recorded for a spoken conversation, so the session ledger names what ran. */
export const LIVE_PROVIDER = VOICE_LEDGER_PROVIDER;
export const LIVE_MODEL = VOICE_MODEL;
export { relayUrl };
/** The relay reports accepted input PCM duration, one usage record per call. */
const MS_PER_SECOND = 1000;
/** Measured handoff arrival drift exhausted 700ms; one second covers that trace with bounded startup latency. */
export const LIVE_PLAYOUT_BUFFER_MS = 1_000;

export interface LiveBindingArgs {
  /**
   * The chat a call is recorded against, read when the call starts and when a request is made.
   * `null` while the call is not tied to a chat; the desktop decides where each request goes.
   */
  conversationId(): string | null;
  voice: string | null;
  substrate: AudioSubstrate;
  /** The Exec API, e.g. `http://127.0.0.1:8080` (used when `voiceAdapter` is omitted). */
  apiBaseUrl: string | (() => string);
  accessToken(): Promise<string | { token: string; generation: number }>;
  voiceAdapter?: VoiceProviderAdapter;
  send(message: VoiceInputToHost): void;
  /** The voice started or stopped speaking; the host publishes a snapshot. */
  onSpeaking(speaking: boolean): void;
  /** A validated turn or its work is pending with nothing audible yet. */
  onThinking?(thinking: boolean): void;
  /** A call came up or went down, so the host can keep it visible between turns. */
  onCall(up: boolean): void;
  /** The conversation could not be reached after retries, or dropped unexpectedly. */
  onUnavailable(reason?: string): void;
  newId(): string;
  /** Lifecycle breadcrumbs for the host log. Never the person's words. */
  log?(message: string): void;
  socketFactory?: RealtimeSocketFactory;
}

/** Shared adapter factory when a caller constructs a live binding directly. */
export interface CallSettings {
  conversationId: string | null;
  model: string;
  voice: string;
  spokenReplies: boolean;
}

/**
 * Whether a new binding only moves a running spoken call to another chat. If so the call stays up:
 * hanging up because the person opened a Task or another chat would cut Exec off mid-answer.
 * Anything else about the call changing (voice, model, replies on or off) restarts it as before.
 */
export function movesCallInPlace(callRunning: boolean, previous: CallSettings | null, next: CallSettings): boolean {
  return callRunning && previous !== null && previous.spokenReplies && next.spokenReplies
    && previous.conversationId !== next.conversationId
    && previous.model === next.model && previous.voice === next.voice;
}

export function createLiveBinding(args: LiveBindingArgs): LiveVoiceInput {
  const { send } = args;
  const log = args.log ?? (() => undefined);
  let authGeneration: number | undefined;
  let activeCallId: string | null = null;
  const adapter =
    args.voiceAdapter ??
    createGeminiVoiceAdapter({
      apiBaseUrl: args.apiBaseUrl,
      accessToken: args.accessToken,
      ...(args.socketFactory ? { socketFactory: args.socketFactory } : {}),
    });
  return adapter.createLiveInput({
    substrate: args.substrate,
    onAuthenticated: (generation) => {
      authGeneration = generation;
    },
    voice: args.voice,
    playoutBufferMs: LIVE_PLAYOUT_BUFFER_MS,
    ...(args.socketFactory ? { socketFactory: args.socketFactory } : {}),
    newId: args.newId,
    onSpeaking: args.onSpeaking,
    ...(args.onThinking ? { onThinking: args.onThinking } : {}),
    onAwaitingReply: () => send({ t: 'awaiting_reply' }),
    onDiagnostic: log,
    onTranscript: (role, delta) => {
      if (!activeCallId || !delta) return;
      send({
        t: 'live_caption',
        realtime_session_id: activeCallId,
        role,
        delta: delta.slice(0, 2_000),
      });
    },
    onNarration: (id, phase) => send({ t: 'narration', id, phase }),
    onToolCall: ({ callId, name, args }) => send({ t: 'tool_call', call_id: callId, name, arguments: JSON.stringify(args) }),
    onUnavailable: args.onUnavailable,
    onSessionStarted: ({ id, startedAt }) => {
      log(`live call started (${id})`);
      activeCallId = id;
      args.onCall(true);
      const conversationId = args.conversationId();
      send({
        t: 'realtime_session_started',
        ...(conversationId === null ? {} : { conversation_id: conversationId }),
        realtime_session_id: id,
        ...(authGeneration === undefined ? {} : { auth_generation: authGeneration }),
        provider: LIVE_PROVIDER,
        model: LIVE_MODEL,
        voice: args.voice ?? 'default',
        surface: 'console',
        started_at: startedAt,
        capture_kind: 'voice',
      });
    },
    onSessionEnded: (id, reason, inputSeconds) => {
      log(`live call ended (${id}): ${reason}, ${inputSeconds}s of input audio`);
      if (activeCallId === id) { activeCallId = null; args.onCall(false); }
      const now = Date.now();
      send({ t: 'realtime_session_ended', realtime_session_id: id, reason, ended_at: now });
      if (inputSeconds <= 0) return;
      send({
        t: 'realtime_usage',
        realtime_session_id: id,
        request_id: `${id}:voice`,
        provider: LIVE_PROVIDER,
        model: LIVE_MODEL,
        input_tokens: 0,
        output_tokens: 0,
        cached_read_tokens: 0,
        audio_input_tokens: 0,
        audio_output_tokens: 0,
        total_tokens: 0,
        audio_input_ms: Math.round(inputSeconds * MS_PER_SECOND),
        created_at: now,
      });
    },
    onRequest: (task, sessionId) => {
      log(`live request handed to the conversation (${task.id})`);
      const conversationId = args.conversationId();
      send({
        t: 'realtime_transcript',
        ...(conversationId === null ? {} : { conversation_id: conversationId }),
        realtime_session_id: sessionId,
        message_id: `${sessionId}:request:${task.id}`,
        delegation_id: task.id,
        text: task.request.slice(0, 8000),
        created_at: Date.now(),
      });
    },
  });
}
