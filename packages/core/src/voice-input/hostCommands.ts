/** Dispatch validated commands without owning process or session lifetime. */
import { resolveCallVoice } from './binding.js';
import type { Runtime, VoiceHostState } from './hostTypes.js';
import type { HostToVoiceInput, VoiceInputToHost } from './protocol.js';
import type { DictationController } from './dictationController.js';
import type { TalkKeys } from './talkKeys.js';
import type { WakeListening } from './wakeListening.js';

export interface CommandPorts {
  bindConversation(active: Runtime, id: string | null, model?: string, voice?: string, spoken?: boolean, force?: boolean): Promise<void>;
  clearBinding(active: Runtime): Promise<void>;
  applyCaptureGate(active: Runtime): void;
  clearFailure?(): void;
  shutdown(active: Runtime): Promise<void>;
  send(message: VoiceInputToHost): void;
  diag(message: string): void;
  talkKeys: Pick<TalkKeys, 'pressed' | 'released' | 'reset'>;
  wake: Pick<WakeListening, 'setEnabled'>;
  dictation: Pick<DictationController, 'start' | 'stop' | 'cancel' | 'retry'>;
}

/**
 * Muting belongs to the call it was made in. When nothing is using the microphone, the next call
 * starts unmuted: a mute left over from a finished call, or from a sign-out, would keep the
 * microphone shut with no call, and so no pill, left to unmute it.
 */
function startUnmutedWhenIdle(state: VoiceHostState): void {
  if (!state.pttHeld && !state.handsfreeLocked && state.liveCallUp === false) {
    state.voiceMuted = false;
    state.voiceSession?.setMuted?.(false);
  }
}

export function dispatchVoiceCommand(state: VoiceHostState, active: Runtime, message: HostToVoiceInput, ops: CommandPorts): void {
  switch (message.t) {
    case 'bind_conversation':
      void ops.bindConversation(
        active,
        message.conversation_id ?? null,
        message.realtime_model,
        message.realtime_voice,
        message.spoken_replies,
      );
      return;
    case 'unbind_conversation':
      if (message.conversation_id && state.voiceBinding?.conversationId === message.conversation_id) void ops.clearBinding(active);
      return;
    case 'release_voice':
      ops.clearFailure?.();
      ops.talkKeys.reset();
      state.pttHeld = false;
      state.handsfreeLocked = false;
      ops.applyCaptureGate(active);
      return;
    case 'end_call':
      ops.clearFailure?.();
      ops.talkKeys.reset();
      state.pttHeld = false;
      state.handsfreeLocked = false;
      // Retire the session before closing capture can submit a new silence tail.
      void state.liveInput?.endCall();
      ops.applyCaptureGate(active);
      return;
    case 'toggle_capture':
      ops.clearFailure?.();
      startUnmutedWhenIdle(state);
      state.pttHeld = !state.pttHeld;
      ops.applyCaptureGate(active);
      return;
    case 'ptt_start':
      ops.clearFailure?.();
      startUnmutedWhenIdle(state);
      ops.talkKeys.pressed();
      state.pttHeld = true;
      ops.applyCaptureGate(active);
      return;
    case 'ptt_stop':
      if (!state.pttHeld) {
        ops.talkKeys.released();
        return;
      }
      state.pttHeld = false;
      ops.applyCaptureGate(active);
      ops.talkKeys.released();
      return;
    case 'handsfree_start': {
      ops.clearFailure?.();
      startUnmutedWhenIdle(state);
      ops.talkKeys.reset();
      // An open push-to-talk hold keeps the gate open, so tell the live turn directly that it locked hands-free.
      const heldTurn = state.pttHeld && !state.voiceMuted;
      state.pttHeld = false;
      state.handsfreeLocked = true;
      if (heldTurn) state.liveInput?.micOpened(false);
      ops.applyCaptureGate(active);
      return;
    }
    case 'handsfree_stop':
      state.handsfreeLocked = false;
      ops.applyCaptureGate(active);
      return;
    case 'handsfree_toggle': {
      ops.clearFailure?.();
      startUnmutedWhenIdle(state);
      ops.talkKeys.reset();
      // A hold switched to hands-free keeps the gate open, so the gate reports no change: the voice is
      // told here, as hold-to-lock does, or it stays in push-to-talk and never answers on its own.
      const heldTurn = state.pttHeld && !state.voiceMuted;
      state.pttHeld = false;
      state.handsfreeLocked = !state.handsfreeLocked;
      if (heldTurn && state.handsfreeLocked) state.liveInput?.micOpened(false);
      if (!state.handsfreeLocked) void state.liveInput?.endCall();
      ops.applyCaptureGate(active);
      return;
    }
    case 'barge_in':
      state.voiceSession?.bargeIn();
      state.liveInput?.bargeIn();
      return;
    case 'stop_speaking':
      state.liveInput?.stopSpeaking();
      return;
    case 'set_spoken_replies':
      if (state.voiceBinding && state.voiceBinding.spokenReplies !== message.enabled) {
        void ops.bindConversation(active, state.voiceBinding.conversationId, undefined, undefined, message.enabled);
      }
      return;
    case 'set_wake_listening':
      ops.wake.setEnabled(message.enabled);
      return;
    case 'set_voice': {
      const voice = resolveCallVoice(message.voice, active.cfg.realtimeVoice);
      if (state.voiceBinding && state.voiceBinding.voice !== voice) {
        void ops.bindConversation(active, state.voiceBinding.conversationId, undefined, voice, state.voiceBinding.spokenReplies);
      }
      return;
    }
    case 'narrate':
      if (state.liveInput) state.liveInput.narrate(message.id, message.text);
      else ops.send({ t: 'narration', id: message.id, phase: 'skipped' });
      return;
    case 'screen_image':
      state.liveInput?.screenImage(message.data);
      return;
    case 'tool_result':
      state.liveInput?.toolResult(message.call_id, parseToolOutput(message.output));
      return;
    case 'delegation_update':
      ops.diag(`live update for ${message.delegation_id}: ${message.kind}`);
      state.liveInput?.update(message.delegation_id, message.kind, message.text);
      return;
    case 'set_voice_muted':
      ops.talkKeys.reset();
      state.voiceMuted = message.muted;
      state.voiceSession?.setMuted?.(state.voiceMuted);
      if (state.voiceMuted) {
        state.voiceSession?.discardPending();
        state.voiceSession?.bargeIn();
        state.liveInput?.bargeIn();
      }
      ops.applyCaptureGate(active);
      return;
    case 'retry_voice':
      ops.clearFailure?.();
      if (state.voiceBinding) {
        void ops.bindConversation(active, state.voiceBinding.conversationId, undefined, undefined, state.voiceBinding.spokenReplies, true);
      } else {
        ops.applyCaptureGate(active);
      }
      return;
    case 'dictation_start':
      ops.dictation.start(message.take_id, message.language);
      return;
    case 'dictation_stop':
      ops.dictation.stop(message.take_id);
      return;
    case 'dictation_cancel':
      ops.dictation.cancel();
      return;
    case 'dictation_retry':
      ops.dictation.retry(message.take_id);
      return;
    case 'shutdown':
      void ops.shutdown(active);
      return;
    case 'hello':
    case 'auth_session':
    case 'auth_cleared':
      return;
  }
}

/** The desktop's answer is JSON text; one that is not still reaches the model, as plain text. */
function parseToolOutput(output: string): unknown {
  try {
    return JSON.parse(output);
  } catch {
    return { ok: false, note: output.slice(0, 500) };
  }
}
