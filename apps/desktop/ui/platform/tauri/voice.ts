import type { Mode } from './event-contract.js';
import {
  invokeAcceptedCommand,
} from './acceptance.js';
import { invokeFinite } from './client.js';
import { isBrowserPreview, mockCommand } from './runtime.js';

export type { CommandAcceptance as VoiceInputAcceptance } from './acceptance.js';

/** Send a bounded Voice Input Host action and reject an explicit refusal. */
export const invokeVoiceInput = invokeAcceptedCommand;

/** Start a session; `mode` is the summon gesture the hotkey layer resolved. */
export const wake = (mode: Mode): Promise<void> => invokeVoiceInput('wake', { mode });

/** Mode 1 second tap: commit the captured utterance and let the agent run. */
export const send = (): Promise<void> => invokeVoiceInput('send');

/** Abort the active turn and return to idle. */
export const cancel = (): Promise<void> => invokeVoiceInput('cancel');

/** Upgrade the current session to Mode 2 (locked, full-duplex). */
export const lockHandsfree = (): Promise<void> => invokeVoiceInput('lock_handsfree');

/** Finish the voice session. */
export const endSession = (): Promise<void> => invokeVoiceInput('end_session');

/** Silence wake/summon for `mins` minutes (meetings, screen shares). */
export const snooze = (mins: number): Promise<void> =>
  isBrowserPreview ? mockCommand('snooze', { mins }) : invokeFinite('snooze', { mins });

/** Open the Exec Console on a core-relayed route. */
export const openExecConsole = (page: string): Promise<void> =>
  isBrowserPreview
    ? mockCommand('open_exec_console', { page })
    : invokeFinite('open_exec_console', { page });

/** Open the Exec Console on a session route. */
export const expandSession = (sessionId: string): Promise<void> =>
  isBrowserPreview
    ? mockCommand('expand_session', { session_id: sessionId })
    : invokeFinite('expand_session', { session_id: sessionId });

/** Hide the Console and restore the resting pill. */
export const collapseToPill = (): Promise<void> =>
  isBrowserPreview ? mockCommand('collapse_to_pill') : invokeFinite('collapse_to_pill');

/** Bind voice capture to an already-created Harness Host conversation. */
export const bindVoiceConversation = (conversationId: string): Promise<void> =>
  invokeVoiceInput('bind_voice_conversation', { conversation_id: conversationId });

export const unbindVoiceConversation = (conversationId: string): Promise<void> =>
  invokeVoiceInput('unbind_voice_conversation', { conversation_id: conversationId });

/** Release microphone capture without affecting the Harness Host session. */
export const releaseVoiceInput = (): Promise<void> => invokeVoiceInput('release_voice_input');

/** Toggle the exec-audiod-owned microphone privacy gate. */
export const setVoiceMuted = (muted: boolean): Promise<void> =>
  invokeVoiceInput('set_voice_muted', { muted });

/** Retry the current voice connection while preserving the active conversation. */
export const retryVoice = (): Promise<void> => invokeVoiceInput('retry_voice');
