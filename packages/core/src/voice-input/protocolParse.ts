/** Bounded desktop command parsing before host dispatch. */
import type {
 HostToVoiceInput, AuthClearedMessage, ReleaseVoiceMessage, EndCallMessage, ToggleCaptureMessage,
 PttStartMessage, PttStopMessage, HandsfreeStartMessage, HandsfreeStopMessage, HandsfreeToggleMessage, BargeInMessage,
 StopSpeakingMessage, RetryVoiceMessage, ShutdownMessage,
} from './protocol.js';
import type { DictationCancelMessage } from './dictationProtocol.js';
import { MAX_SCREEN_IMAGE_CHARS } from './screenImage.js';

type UnknownRecord = Record<string, unknown>;
const MAX_PROTOCOL_STRING_LENGTH = 8_192;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const MAX_TAKE_ID_LENGTH = 64;
/** A BCP-47 tag, checked here because the relay forwards it to the transcription provider. */
const LANGUAGE_TAG = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$/;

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

function takeIdOf(value: UnknownRecord): string | null {
  const id = string(value.take_id);
  return id !== null && id !== '' && id.length <= MAX_TAKE_ID_LENGTH ? id : null;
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
      const conversationId = optionalString(value.conversation_id);
      const model = optionalString(value.realtime_model);
      const voice = optionalString(value.realtime_voice);
      const spoken = value.spoken_replies;
      return conversationId === null || model === null || voice === null
        || (spoken !== undefined && typeof spoken !== 'boolean')
        ? null
        : {
            t: 'bind_conversation',
            ...(conversationId === undefined ? {} : { conversation_id: conversationId }),
            ...(model === undefined ? {} : { realtime_model: model }),
            ...(voice === undefined ? {} : { realtime_voice: voice }),
            ...(spoken === undefined ? {} : { spoken_replies: spoken }),
          };
    }
    case 'delegation_update': {
      const id = string(value.delegation_id);
      const text = string(value.text);
      const kind = value.kind;
      return id === null || text === null
        || (kind !== 'progress' && kind !== 'say' && kind !== 'status' && kind !== 'done' && kind !== 'failed')
        ? null
        : { t: 'delegation_update', delegation_id: id, kind, text };
    }
    case 'narrate': {
      const id = string(value.id);
      const text = string(value.text);
      return id === null || id === '' || text === null || text.trim() === '' || Object.keys(value).length !== 3
        ? null
        : { t: 'narrate', id, text };
    }
    case 'screen_image': {
      const data = value.data;
      return value.mime_type !== 'image/jpeg' || Object.keys(value).length !== 3 || typeof data !== 'string'
        || data.length === 0 || data.length > MAX_SCREEN_IMAGE_CHARS || data.length % 4 !== 0
        || !data.startsWith('/9j/') || !BASE64.test(data)
        ? null
        : { t: 'screen_image', mime_type: 'image/jpeg', data };
    }
    case 'tool_result': {
      const callId = string(value.call_id);
      const output = string(value.output);
      return callId === null || callId === '' || output === null || Object.keys(value).length !== 3
        ? null
        : { t: 'tool_result', call_id: callId, output };
    }
    case 'unbind_conversation': {
      const conversationId = string(value.conversation_id);
      return conversationId === null ? null : { t: 'unbind_conversation', conversation_id: conversationId };
    }
    case 'release_voice': return emptyMessage('release_voice', value) as ReleaseVoiceMessage | null;
    case 'end_call': return emptyMessage('end_call', value) as EndCallMessage | null;
    case 'toggle_capture': return emptyMessage('toggle_capture', value) as ToggleCaptureMessage | null;
    case 'ptt_start': return emptyMessage('ptt_start', value) as PttStartMessage | null;
    case 'ptt_stop': return emptyMessage('ptt_stop', value) as PttStopMessage | null;
    case 'handsfree_start': return emptyMessage('handsfree_start', value) as HandsfreeStartMessage | null;
    case 'handsfree_stop': return emptyMessage('handsfree_stop', value) as HandsfreeStopMessage | null;
    case 'handsfree_toggle': return emptyMessage('handsfree_toggle', value) as HandsfreeToggleMessage | null;
    case 'barge_in': return emptyMessage('barge_in', value) as BargeInMessage | null;
    case 'stop_speaking': return emptyMessage('stop_speaking', value) as StopSpeakingMessage | null;
    case 'set_voice_muted': return typeof value.muted === 'boolean' ? { t: 'set_voice_muted', muted: value.muted } : null;
    case 'retry_voice': return emptyMessage('retry_voice', value) as RetryVoiceMessage | null;
    case 'set_spoken_replies':
      return typeof value.enabled === 'boolean' ? { t: 'set_spoken_replies', enabled: value.enabled } : null;
    case 'set_wake_listening':
      return typeof value.enabled === 'boolean' && Object.keys(value).length === 2
        ? { t: 'set_wake_listening', enabled: value.enabled }
        : null;
    case 'set_voice':
      return typeof value.voice === 'string' ? { t: 'set_voice', voice: value.voice } : null;
    case 'dictation_start': {
      const takeId = takeIdOf(value);
      const language = value.language;
      const keys = Object.keys(value).length;
      if (takeId === null || (language !== undefined && (typeof language !== 'string' || !LANGUAGE_TAG.test(language)))) return null;
      if (keys !== (language === undefined ? 2 : 3)) return null;
      return { t: 'dictation_start', take_id: takeId, ...(language === undefined ? {} : { language }) };
    }
    case 'dictation_stop': {
      const takeId = takeIdOf(value);
      return takeId === null || Object.keys(value).length !== 2 ? null : { t: 'dictation_stop', take_id: takeId };
    }
    case 'dictation_retry': {
      const takeId = takeIdOf(value);
      return takeId === null || Object.keys(value).length !== 2 ? null : { t: 'dictation_retry', take_id: takeId };
    }
    case 'dictation_cancel': return emptyMessage('dictation_cancel', value) as DictationCancelMessage | null;
    case 'shutdown': return emptyMessage('shutdown', value) as ShutdownMessage | null;
    default: return null;
  }
}
