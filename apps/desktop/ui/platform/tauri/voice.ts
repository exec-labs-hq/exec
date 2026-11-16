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

/** Bring the Exec Console forward, on `page` when given (a Console route key), else as it is. */
export const openExecConsole = (page?: string): Promise<void> => {
  const args = page === undefined ? {} : { page };
  return isBrowserPreview ? mockCommand('open_exec_console', args) : invokeFinite('open_exec_console', args);
};

/** Open the Exec Console on a session route. */
export const expandSession = (sessionId: string): Promise<void> =>
  isBrowserPreview
    ? mockCommand('expand_session', { session_id: sessionId })
    : invokeFinite('expand_session', { session_id: sessionId });

/** Hide the Console and restore the resting pill. */
export const collapseToPill = (): Promise<void> =>
  isBrowserPreview ? mockCommand('collapse_to_pill') : invokeFinite('collapse_to_pill');

/**
 * Bind voice capture. With a conversation the call is recorded against it; with `null` the call is
 * not tied to a chat and each spoken request is sent where its destination says.
 */
export const bindVoiceConversation = (conversationId: string | null): Promise<void> =>
  // The key is left out for no chat: the native side reads a missing key as "no chat".
  invokeVoiceInput('bind_voice_conversation', conversationId === null ? undefined : { conversation_id: conversationId });

export const unbindVoiceConversation = (conversationId: string): Promise<void> =>
  invokeVoiceInput('unbind_voice_conversation', { conversation_id: conversationId });

/** Release microphone capture without affecting the Harness Host session. */
export const releaseVoiceInput = (): Promise<void> => invokeVoiceInput('release_voice_input');

/** Stop the voice mid-sentence, as a lesson's stop button does. The microphone and the call stay as they are. */
export const stopSpeaking = (): Promise<void> => invokeVoiceInput('voice_stop_speaking');

/** Toggle the exec-audiod-owned microphone privacy gate. */
export const setVoiceMuted = (muted: boolean): Promise<void> =>
  invokeVoiceInput('set_voice_muted', { muted });

/**
 * What became of a request the person spoke, so the voice can say it. `status` is a note about what
 * the agent is doing now, said in the voice's own words only if the voice is quiet, otherwise dropped.
 */
export type DelegationUpdateKind = 'progress' | 'say' | 'status' | 'done' | 'failed';

export const voiceDelegationUpdate = (
  delegationId: string,
  kind: DelegationUpdateKind,
  text: string,
): Promise<void> =>
  invokeVoiceInput('voice_delegation_update', { delegation_id: delegationId, kind, text });

/** Ask the voice to say one lesson line word for word. What happens to it arrives as `voice:narration`. */
export const narrateLine = (id: string, text: string): Promise<void> =>
  invokeVoiceInput('voice_narrate', { id, text });

/** Answer a function the voice model called (`voice:tool_call`). `output` is what the model reads, as JSON. */
export const voiceToolResult = (callId: string, output: unknown): Promise<void> =>
  invokeVoiceInput('voice_tool_result', { call_id: callId, output: JSON.stringify(output) });

/** Retry the current voice connection while preserving the active conversation. */
export const retryVoice = (): Promise<void> => invokeVoiceInput('retry_voice');
