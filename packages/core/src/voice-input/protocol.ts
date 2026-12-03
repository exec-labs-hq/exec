/** Voice Input Host NDJSON contract: capture, spoken requests and process lifecycle.
 * Coding work stays in the desktop's selected Harness Host conversation. */

import type { ScreenImageMessage } from './screenImage.js';
import type { AwaitingReplyMessage, SetWakeListeningMessage, UnheardSpeechMessage, WakeDetectedMessage, WakeStatus, WakeStatusMessage } from './wakeProtocol.js';
export type { AwaitingReplyMessage, SetWakeListeningMessage, UnheardSpeechMessage, WakeDetectedMessage, WakeStatus, WakeStatusMessage };
import type { DictationCancelMessage, DictationFailedMessage, DictationResultMessage, DictationRetryMessage, DictationStartMessage, DictationStopMessage } from './dictationProtocol.js';
import type { LiveCaptionMessage, LiveCaptionRole } from './liveCaptionProtocol.js';
export type { LiveCaptionMessage, LiveCaptionRole };
export { VOICE_INPUT_PROTOCOL_VERSION } from './protocol.generated.js';
export interface HelloMessage {
  t: 'hello';
  v: number;
}

export interface AuthSessionMessage {
  t: 'auth_session';
  access_token: string;
  expires_at: number;
  generation: number;
}

export interface AuthClearedMessage {
  t: 'auth_cleared';
}

/**
 * Bind microphone input. With a conversation id the request goes there; without one the call is
 * not tied to a chat and the desktop decides where each request goes.
 */
export interface BindConversationMessage {
  t: 'bind_conversation';
  conversation_id?: string;
  realtime_model?: string;
  realtime_voice?: string;
  /** Speak replies aloud instead of only transcribing. Absent means transcription only. */
  spoken_replies?: boolean;
}

export interface UnbindConversationMessage {
  t: 'unbind_conversation';
  conversation_id: string;
}

export interface ReleaseVoiceMessage { t: 'release_voice'; }
/** Hang up the spoken call. The next time the person talks, a new call starts. */
export interface EndCallMessage { t: 'end_call'; }
export interface ToggleCaptureMessage { t: 'toggle_capture'; }
export interface PttStartMessage { t: 'ptt_start'; }
export interface PttStopMessage { t: 'ptt_stop'; }
export interface HandsfreeStartMessage { t: 'handsfree_start'; }
export interface HandsfreeStopMessage { t: 'handsfree_stop'; }
/** Flip hands-free on or off. Turning it off also hangs up the spoken call. */
export interface HandsfreeToggleMessage { t: 'handsfree_toggle'; }
export interface BargeInMessage { t: 'barge_in'; }
/** Stop the voice mid-sentence, such as a lesson's stop button. The microphone and the call are untouched. */
export interface StopSpeakingMessage { t: 'stop_speaking'; }
export interface SetVoiceMutedMessage { t: 'set_voice_muted'; muted: boolean; }
export interface RetryVoiceMessage { t: 'retry_voice'; }
/** Turn spoken replies on or off for the conversation that is already bound, without rebinding it. */
export interface SetSpokenRepliesMessage {
  t: 'set_spoken_replies';
  enabled: boolean;
}

/** Change the spoken voice for the conversation that is already bound. An empty name means the default voice. */
export interface SetVoiceMessage {
  t: 'set_voice';
  voice: string;
}

/**
 * Say one lesson line aloud, as written. `id` names the line; `narration` messages with the same
 * id report when it is audible and when it is over. Only meaningful while a spoken call is up.
 */
export interface NarrateMessage {
  t: 'narrate';
  id: string;
  text: string;
}

export interface ShutdownMessage {
  t: 'shutdown';
}

/**
 * The desktop's report on a request it was given with `realtime_transcript.delegation_id`.
 * `progress` is background, `say` is spoken now, `status` is said only if the voice is quiet, `done` and `failed` end it.
 */
export interface DelegationUpdateMessage {
  t: 'delegation_update';
  delegation_id: string;
  kind: 'progress' | 'say' | 'status' | 'done' | 'failed';
  text: string;
}

/**
 * The desktop's answer to a `tool_call`. `output` is JSON text the delegate model reads, so it states
 * plainly what happened (or why it could not), with nothing the person should not hear.
 */
export interface ToolResultMessage {
  t: 'tool_result';
  call_id: string;
  output: string;
}

export type HostToVoiceInput =
  | HelloMessage
  | AuthSessionMessage
  | AuthClearedMessage
  | BindConversationMessage
  | UnbindConversationMessage
  | ReleaseVoiceMessage
  | EndCallMessage
  | ToggleCaptureMessage
  | PttStartMessage
  | PttStopMessage
  | HandsfreeStartMessage
  | HandsfreeStopMessage
  | HandsfreeToggleMessage
  | BargeInMessage
  | StopSpeakingMessage
  | SetVoiceMutedMessage
  | RetryVoiceMessage
  | SetSpokenRepliesMessage
  | SetVoiceMessage
  | DelegationUpdateMessage
  | NarrateMessage | ScreenImageMessage
  | DictationStartMessage | DictationStopMessage | DictationCancelMessage | DictationRetryMessage
  | ToolResultMessage
  | SetWakeListeningMessage
  | ShutdownMessage;

/**
 * What the voice is doing right now. `connected` is a spoken call that is up while nobody is
 * talking and the microphone is closed, so the call stays visible between turns and while muted.
 * `thinking` is a validated turn, or work it asked for, pending with nothing audible yet.
 * `arming` is the talk keys held with nothing said yet: holding on in silence locks hands-free.
 */
export type VoiceInputState = 'idle' | 'listening' | 'arming' | 'locked' | 'speaking' | 'thinking' | 'connected' | 'error';

export interface ReadyMessage {
  t: 'ready';
  v: number;
  voice_ok: boolean;
  engine_ok: boolean;
  realtime_model: string;
}

export interface VoiceSnapshotMessage {
  t: 'voice_snapshot';
  conversation_id?: string;
  state: VoiceInputState;
  muted: boolean;
  /** Hands-free is locked, whatever `state` says: the microphone stays open while the voice speaks or works. */
  hands_free: boolean;
  error?: string;
}

export interface LevelMessage {
  t: 'level';
  v: number;
}

export type HistoryCaptureKind = 'voice' | 'chat_dictation';

export interface RealtimeSessionStartedMessage {
  t: 'realtime_session_started';
  conversation_id?: string;
  realtime_session_id: string;
  auth_generation?: number;
  predecessor_id?: string;
  provider: string;
  model: string;
  voice: string;
  surface: string;
  started_at: number;
  capture_kind?: HistoryCaptureKind;
}

export interface RealtimeSessionEndedMessage {
  t: 'realtime_session_ended';
  realtime_session_id: string;
  reason: string;
  ended_at: number;
}

/** A finalized, user-authored transcript.  It has not been persisted yet. */
export interface RealtimeTranscriptMessage {
  t: 'realtime_transcript';
  conversation_id?: string;
  realtime_session_id: string;
  message_id: string;
  text: string;
  created_at: number;
  /** Present when this is a request from the spoken conversation that expects a `delegation_update`. */
  delegation_id?: string;
  /** A completed dictation whose original chat is no longer current. Never deliver it to chat. */
  history_only?: boolean;
}

export interface RealtimeUsageMessage {
  t: 'realtime_usage';
  realtime_session_id: string;
  request_id: string;
  provider: string;
  model: string;
  input_tokens: number;
  output_tokens: number;
  cached_read_tokens: number;
  audio_input_tokens: number;
  audio_output_tokens: number;
  total_tokens: number;
  created_at: number;
  /** Voice time for providers that bill by the second. */
  audio_input_ms?: number;
}

/**
 * What happened to a line asked for with `narrate`. `started` means it is audible now. Exactly one of
 * the other three follows: `ended` (it was spoken), `interrupted` (the person spoke over it), or
 * `skipped` (it was never heard: no call, or the voice did not take it up).
 */
export interface NarrationMessage {
  t: 'narration';
  id: string;
  phase: 'started' | 'ended' | 'interrupted' | 'skipped';
}

/**
 * The delegate model called a function the desktop owns (switch project, choose agent, list options,
 * explain). The desktop runs it and answers with `tool_result` carrying the same `call_id`.
 * `arguments` is the JSON text the model wrote.
 */
export interface ToolCallMessage {
  t: 'tool_call';
  call_id: string;
  name: string;
  arguments: string;
}

export interface FatalMessage {
  t: 'fatal';
  message: string;
}

export interface AuthTokenRequiredMessage {
  t: 'auth_token_required';
  min_validity_seconds: number;
  observed_generation: number;
}

export type VoiceInputToHost =
  | ReadyMessage
  | VoiceSnapshotMessage
  | LevelMessage
  | RealtimeSessionStartedMessage
  | RealtimeSessionEndedMessage
  | RealtimeTranscriptMessage
  | RealtimeUsageMessage
  | NarrationMessage
  | ToolCallMessage
  | FatalMessage
  | AuthTokenRequiredMessage
  | UnheardSpeechMessage
  | AwaitingReplyMessage
  | WakeDetectedMessage
  | WakeStatusMessage | DictationResultMessage | DictationFailedMessage | LiveCaptionMessage;

/** Code-generation root.  Runtime frames are one member of either union. */
export interface VoiceInputProtocolSchema {
  host_to_voice_input: HostToVoiceInput;
  voice_input_to_host: VoiceInputToHost;
}

export { parseHostToVoiceInput } from './protocolParse.js';

export function encodeVoiceInputMessage(message: VoiceInputToHost): string {
  return `${JSON.stringify(message)}\n`;
}
