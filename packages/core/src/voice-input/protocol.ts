/**
 * Voice Input Host protocol.
 *
 * This NDJSON contract is intentionally limited to microphone capture,
 * realtime transcription, local memory maintenance, and process lifecycle.
 * Coding tasks never cross this boundary.  Final user transcripts are
 * delivered by the desktop to the selected Harness Host conversation.
 */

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

/** Bind microphone input to an existing Harness Host conversation. */
export interface BindConversationMessage {
  t: 'bind_conversation';
  conversation_id: string;
  realtime_model?: string;
  realtime_voice?: string;
}

export interface UnbindConversationMessage {
  t: 'unbind_conversation';
  conversation_id: string;
}

export interface ReleaseVoiceMessage {
  t: 'release_voice';
}

export interface ToggleCaptureMessage {
  t: 'toggle_capture';
}

export interface PttStartMessage {
  t: 'ptt_start';
}

export interface PttStopMessage {
  t: 'ptt_stop';
}

export interface HandsfreeStartMessage {
  t: 'handsfree_start';
}

export interface HandsfreeStopMessage {
  t: 'handsfree_stop';
}

export interface BargeInMessage {
  t: 'barge_in';
}

export interface SetVoiceMutedMessage {
  t: 'set_voice_muted';
  muted: boolean;
}

export interface RetryVoiceMessage {
  t: 'retry_voice';
}

export interface MemorySearchMessage {
  t: 'memory_search';
  query: string;
  kind?: string;
}

export interface MemoryGetMessage {
  t: 'memory_get';
  id: string;
}

export interface MemoryListMessage {
  t: 'memory_list';
  filters?: Record<string, unknown>;
  limit?: number;
  cursor?: string;
}

export interface MemoryCreateMessage {
  t: 'memory_create';
  node: Record<string, unknown>;
  edges?: Record<string, unknown>[];
}

export interface MemoryUpdateMessage {
  t: 'memory_update';
  id: string;
  patch: Record<string, unknown>;
}

export interface MemoryDeleteMessage {
  t: 'memory_delete';
  id: string;
}

export interface MemoryPinMessage {
  t: 'memory_pin';
  id: string;
  pinned: boolean;
}

export interface MemoryForgetMessage {
  t: 'memory_forget';
  id: string;
}

export interface MemoryGetStatsMessage {
  t: 'memory_get_stats';
}

export interface ShutdownMessage {
  t: 'shutdown';
}

export type HostToVoiceInput =
  | HelloMessage
  | AuthSessionMessage
  | AuthClearedMessage
  | BindConversationMessage
  | UnbindConversationMessage
  | ReleaseVoiceMessage
  | ToggleCaptureMessage
  | PttStartMessage
  | PttStopMessage
  | HandsfreeStartMessage
  | HandsfreeStopMessage
  | BargeInMessage
  | SetVoiceMutedMessage
  | RetryVoiceMessage
  | MemorySearchMessage
  | MemoryGetMessage
  | MemoryListMessage
  | MemoryCreateMessage
  | MemoryUpdateMessage
  | MemoryDeleteMessage
  | MemoryPinMessage
  | MemoryForgetMessage
  | MemoryGetStatsMessage
  | ShutdownMessage;

export type VoiceInputState = 'idle' | 'listening' | 'locked' | 'error';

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
  error?: string;
}

export interface LevelMessage {
  t: 'level';
  v: number;
}

export interface RealtimeSessionStartedMessage {
  t: 'realtime_session_started';
  conversation_id: string;
  realtime_session_id: string;
  predecessor_id?: string;
  provider: string;
  model: string;
  voice: string;
  surface: string;
  started_at: number;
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
  conversation_id: string;
  realtime_session_id: string;
  message_id: string;
  text: string;
  created_at: number;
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
}

export type VoiceMemoryEventKind =
  | 'memory_result'
  | 'memory_item'
  | 'memory_list'
  | 'memory_stats'
  | 'memory_changed';

export interface MemoryEventMessage {
  t: 'memory_event';
  conversation_id: string;
  kind: VoiceMemoryEventKind;
  payload: Record<string, unknown>;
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
  | MemoryEventMessage
  | FatalMessage
  | AuthTokenRequiredMessage;

/** Code-generation root.  Runtime frames are one member of either union. */
export interface VoiceInputProtocolSchema {
  host_to_voice_input: HostToVoiceInput;
  voice_input_to_host: VoiceInputToHost;
}

type UnknownRecord = Record<string, unknown>;
const MAX_PROTOCOL_STRING_LENGTH = 8_192;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function string(value: unknown): string | null {
  return typeof value === 'string' && value.length <= MAX_PROTOCOL_STRING_LENGTH ? value : null;
}

function optionalString(value: unknown): string | undefined | null {
  return value === undefined ? undefined : string(value);
}

function integer(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
}

function optionalInteger(value: unknown): number | undefined | null {
  return value === undefined ? undefined : integer(value);
}

function optionalRecord(value: unknown): UnknownRecord | undefined | null {
  return value === undefined ? undefined : isRecord(value) ? value : null;
}

function requiredRecord(value: unknown): UnknownRecord | null {
  return isRecord(value) ? value : null;
}

function emptyMessage(t: string, value: UnknownRecord): { t: string } | null {
  return Object.keys(value).every((key) => key === 't') ? { t } : null;
}

/**
 * Parse only the narrow Voice Input Host command set.
 *
 * Unknown messages are rejected before dispatch so a stale desktop cannot
 * regain a hidden route into the retired coding runtime.
 */
export function parseHostToVoiceInput(value: unknown): HostToVoiceInput | null {
  if (!isRecord(value) || typeof value.t !== 'string') return null;
  switch (value.t) {
    case 'hello': {
      const v = integer(value.v);
      return v === null ? null : { t: 'hello', v };
    }
    case 'auth_session': {
      const accessToken = string(value.access_token);
      const expiresAt = integer(value.expires_at);
      const generation = integer(value.generation);
      return accessToken === null || expiresAt === null || generation === null
        ? null
        : { t: 'auth_session', access_token: accessToken, expires_at: expiresAt, generation };
    }
    case 'auth_cleared': return emptyMessage('auth_cleared', value) as AuthClearedMessage | null;
    case 'bind_conversation': {
      const conversationId = string(value.conversation_id);
      const model = optionalString(value.realtime_model);
      const voice = optionalString(value.realtime_voice);
      return conversationId === null || model === null || voice === null
        ? null
        : {
            t: 'bind_conversation',
            conversation_id: conversationId,
            ...(model === undefined ? {} : { realtime_model: model }),
            ...(voice === undefined ? {} : { realtime_voice: voice }),
          };
    }
    case 'unbind_conversation': {
      const conversationId = string(value.conversation_id);
      return conversationId === null ? null : { t: 'unbind_conversation', conversation_id: conversationId };
    }
    case 'release_voice': return emptyMessage('release_voice', value) as ReleaseVoiceMessage | null;
    case 'toggle_capture': return emptyMessage('toggle_capture', value) as ToggleCaptureMessage | null;
    case 'ptt_start': return emptyMessage('ptt_start', value) as PttStartMessage | null;
    case 'ptt_stop': return emptyMessage('ptt_stop', value) as PttStopMessage | null;
    case 'handsfree_start': return emptyMessage('handsfree_start', value) as HandsfreeStartMessage | null;
    case 'handsfree_stop': return emptyMessage('handsfree_stop', value) as HandsfreeStopMessage | null;
    case 'barge_in': return emptyMessage('barge_in', value) as BargeInMessage | null;
    case 'set_voice_muted': return typeof value.muted === 'boolean' ? { t: 'set_voice_muted', muted: value.muted } : null;
    case 'retry_voice': return emptyMessage('retry_voice', value) as RetryVoiceMessage | null;
    case 'memory_search': {
      const query = string(value.query);
      const kind = optionalString(value.kind);
      return query === null || kind === null ? null : { t: 'memory_search', query, ...(kind === undefined ? {} : { kind }) };
    }
    case 'memory_get': {
      const id = string(value.id);
      return id === null ? null : { t: 'memory_get', id };
    }
    case 'memory_list': {
      const filters = optionalRecord(value.filters);
      const limit = optionalInteger(value.limit);
      const cursor = optionalString(value.cursor);
      return filters === null || limit === null || cursor === null
        ? null
        : { t: 'memory_list', ...(filters === undefined ? {} : { filters }), ...(limit === undefined ? {} : { limit }), ...(cursor === undefined ? {} : { cursor }) };
    }
    case 'memory_create': {
      const node = requiredRecord(value.node);
      const edges = value.edges;
      const validEdges = edges === undefined || (Array.isArray(edges) && edges.every(isRecord));
      return node === null || !validEdges
        ? null
        : { t: 'memory_create', node, ...(edges === undefined ? {} : { edges: edges as UnknownRecord[] }) };
    }
    case 'memory_update': {
      const id = string(value.id);
      const patch = requiredRecord(value.patch);
      return id === null || patch === null ? null : { t: 'memory_update', id, patch };
    }
    case 'memory_delete': {
      const id = string(value.id);
      return id === null ? null : { t: 'memory_delete', id };
    }
    case 'memory_pin': {
      const id = string(value.id);
      return id === null || typeof value.pinned !== 'boolean' ? null : { t: 'memory_pin', id, pinned: value.pinned };
    }
    case 'memory_forget': {
      const id = string(value.id);
      return id === null ? null : { t: 'memory_forget', id };
    }
    case 'memory_get_stats': return emptyMessage('memory_get_stats', value) as MemoryGetStatsMessage | null;
    case 'shutdown': return emptyMessage('shutdown', value) as ShutdownMessage | null;
    default: return null;
  }
}

export function encodeVoiceInputMessage(message: VoiceInputToHost): string {
  return `${JSON.stringify(message)}\n`;
}
