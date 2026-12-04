import { useCallback, useEffect, useRef, useState } from 'react';

import {
  bindVoiceConversation,
  cancel,
  endSession,
  releaseVoiceInput,
  retryVoice,
  setVoiceMuted,
  wake,
} from '../../../platform/tauri/voice.js';
import { getState } from '../../../platform/tauri/state.js';
import { voiceSettingsGet } from '../../../platform/tauri/voice-settings.js';
import { onDictationView } from '../../../platform/tauri/dictation.js';
import type { ErrorPayload, SessionState } from '../../../platform/tauri/event-contract.js';
import { useCoreEvent } from '../../../components/hooks/index.js';
import { showErrorToast } from '../../../components/toast.js';
import type { PrepareVoiceChat, VoiceChatTarget } from '../model/voice-chat-target.js';

const LIVE_STATES: ReadonlySet<SessionState> = new Set([
  'listening',
  'ptt_capture',
  'ptt_arming',
  'handsfree_locked',
  'on_call',
  'thinking',
  'speaking',
  'acting',
]);

/** True while the person is talking to Exec or Exec is answering. */
export const isLiveVoiceState = (state: SessionState): boolean => LIVE_STATES.has(state);

const CHAT_WAKE_DEADLINE_MS = 8_000;
const START_FAILED: ErrorPayload = { kind: 'voice_start_failed', message: "Couldn't start voice. Use the voice button to try again.", transient: true };
const END_FAILED: ErrorPayload = { kind: 'voice_end_failed', message: "Couldn't end the call. Try again.", transient: true };

export interface VoiceRuntimeStatus {
  error: ErrorPayload | null;
  liveSessionId: string | null;
  chatTarget: VoiceChatTarget | null;
  preparingChat: boolean;
  muted: boolean;
  sessionState: SessionState;
  unavailable: boolean;
  /** True while the person is talking to Exec or Exec is answering. */
  live: boolean;
}

export interface VoiceRuntimeActions {
  activate: () => Promise<void>;
  /** Idle launcher admission. Never interrupts or ends an existing session. */
  start: () => Promise<boolean>;
  /** Hang up the call, whatever it is doing. */
  end: () => Promise<void>;
  release: () => Promise<void>;
  retry: () => Promise<void>;
  /** Reconnect and start hands-free voice from a pill error recovery control. */
  retryCall: () => Promise<void>;
  /** Clear a surfaced voice error so the launcher or ready state returns cleanly. */
  dismissError: () => void;
  setMuted: (muted: boolean) => void;
  /** Hang up a live call, or start one. The one action every Voice button runs. */
  toggle: (prepareChat?: PrepareVoiceChat) => Promise<void>;
  /** Keeps the ambient binder from interrupting a call being handed to a specific chat. */
  chatBindingOwned: () => boolean;
  /** Updates or clears an Editor-scoped Voice target on mid-call editor switches. */
  retargetChat: (target: VoiceChatTarget | null) => void;
}

export interface VoiceRuntime {
  actions: VoiceRuntimeActions;
  status: VoiceRuntimeStatus;
}

/** Mirrors Voice Input Host state while root retains the route transition. */
export function useVoiceRuntime({
  onLiveSession,
}: {
  onLiveSession: () => void;
}): VoiceRuntime {
  const [sessionState, setSessionState] = useState<SessionState>('idle');
  const latestState = useRef<SessionState | null>(null);
  const [liveSessionId, setLiveSessionId] = useState<string | null>(null);
  const liveIdRef = useRef<string | null>(null);
  const [error, setError] = useState<ErrorPayload | null>(null);
  const [muted, setMutedState] = useState(false);
  const startPending = useRef(false);
  const scopedStart = useRef(false);
  const [preparingChat, setPreparingChat] = useState(false);
  const scope = useRef<VoiceChatTarget | null>(null);
  const [chatTarget, setChatTarget] = useState<VoiceChatTarget | null>(null);
  const wakeDeadline = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const clearWakeDeadline = useCallback(() => {
    clearTimeout(wakeDeadline.current);
    wakeDeadline.current = undefined;
  }, []);
  useEffect(() => clearWakeDeadline, [clearWakeDeadline]);
  const setTarget = useCallback((target: VoiceChatTarget | null) => {
    clearWakeDeadline();
    scope.current = target;
    setChatTarget(target);
  }, [clearWakeDeadline]);
  const retargetChat = useCallback((target: VoiceChatTarget | null) => {
    if (target === null) clearWakeDeadline();
    scope.current = target;
    setChatTarget(target);
  }, [clearWakeDeadline]);
  const chatBindingOwned = useCallback(() => scopedStart.current || scope.current !== null, []);
  const unavailable = error !== null
    && error.kind !== 'voice_input_boot'
    && error.kind !== 'microphone_permission'
    && error.kind !== START_FAILED.kind
    && error.kind !== END_FAILED.kind
    && error.kind !== 'dictation_failed'
    && error.kind !== 'dictation_settings_syncing'
    && error.kind !== 'dictation_copy_failed'
    && error.kind !== 'screen_context_failed';

  useCoreEvent('error', setError);
  useCoreEvent('voice:muted', ({ muted: nextMuted }) => setMutedState(nextMuted));
  useCoreEvent('perms:changed', ({ microphone, screenRecording }) => {
    setError((current) => {
      if (!current) return null;
      if (microphone === 'granted' && (current.kind === 'microphone_permission' || (current.kind === 'dictation_failed' && current.fix_deeplink === 'perms'))) return null;
      if (screenRecording === 'granted' && current.kind === 'screen_context_failed' && current.fix_deeplink === 'perms') return null;
      return current;
    });
  });
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    void onDictationView(({ pill }) => {
      if (!active) return;
      // Provider notices never stack: the newer one replaces the older.
      if (pill === 'not_configured') {
        setError((current) => (current?.kind === 'voice_not_configured' || current?.kind === 'dictation_settings_syncing' ? null : current));
        return;
      }
      if (pill === 'failed' || pill === 'failed_expired') return;
      setError((current) => (current?.kind === 'dictation_failed' || current?.kind === 'dictation_settings_syncing' ? null : current));
    }).then((stop) => {
      if (active) unlisten = stop;
      else stop();
    }).catch(() => undefined);
    return () => { active = false; unlisten?.(); };
  }, []);

  useEffect(() => {
    void voiceSettingsGet().catch(() => undefined);
  }, []);

  useEffect(() => {
    void getState().then(({ state, error: snapshotError, muted: snapshotMuted }) => {
      if (state && latestState.current === null) {
        latestState.current = state.state;
        setSessionState(state.state);
      }
      if (snapshotError) setError((current) => current ?? snapshotError);
      setMutedState(snapshotMuted);
    }).catch(() => undefined);
  }, []);

  useCoreEvent('state:changed', (payload) => {
    const live = payload.session_id !== null && LIVE_STATES.has(payload.state);
    latestState.current = payload.state;
    setSessionState(payload.state);
    if (live) { clearWakeDeadline(); onLiveSession(); }
    if (payload.state === 'idle') setError(current => current?.kind === START_FAILED.kind ? current : null);
    if ((payload.state === 'idle' || payload.state === 'error') && (liveIdRef.current !== null || !startPending.current)) {
      setTarget(null);
    }
    if (live) setError((current) => (current?.kind === 'microphone_permission' || current?.kind === 'dictation_failed' || current?.kind === 'dictation_settings_syncing' ? null : current));
    if (live && payload.session_id !== liveIdRef.current) {
      liveIdRef.current = payload.session_id;
      setLiveSessionId(payload.session_id);
    } else if (!live && liveIdRef.current !== null && (payload.state === 'idle' || payload.state === 'error')) {
      liveIdRef.current = null;
      setLiveSessionId(null);
    }
  });

  const dismissError = useCallback((): void => {
    setError(null);
    setSessionState((current) => (current === 'error' ? 'idle' : current));
  }, []);
  const retry = useCallback(async (): Promise<void> => {
    await retryVoice();
    setError(null);
  }, []);
  const retryCall = useCallback(async (): Promise<void> => {
    setError(null);
    try {
      await retryVoice();
      await wake('hands_free');
    } catch {
      showErrorToast("Voice couldn't reconnect. Check your connection and try again.", 'voice:retry');
    }
  }, []);
  const release = useCallback(() => releaseVoiceInput(), []);
  const end = useCallback(async (): Promise<void> => {
    try {
      await endSession();
      setError((current) => (current?.kind === END_FAILED.kind ? null : current));
    } catch {
      setError(END_FAILED);
    }
  }, []);
  const setMuted = useCallback((nextMuted: boolean): void => {
    setMutedState(nextMuted);
    void setVoiceMuted(nextMuted).catch(() => {
      setMutedState((current) => (current === nextMuted ? !nextMuted : current));
      showErrorToast(
        nextMuted ? "Couldn't mute microphone. Try again." : "Couldn't unmute microphone. Try again.",
        'voice:mute',
      );
    });
  }, []);
  const activate = useCallback((): Promise<void> => (
    sessionState === 'error' && unavailable
      ? retry()
      : sessionState === 'idle'
        ? wake('hands_free')
        : cancel()
  ), [retry, sessionState, unavailable]);

  const startCall = useCallback(async (prepareChat?: PrepareVoiceChat): Promise<boolean> => {
    const isIdle = () => (latestState.current ?? 'idle') === 'idle';
    if (!isIdle() || startPending.current || scope.current !== null) return false;
    startPending.current = true;
    scopedStart.current = prepareChat !== undefined;
    if (prepareChat) setPreparingChat(true);
    setTarget(null);
    try {
      if (prepareChat) {
        const { target, isCurrent } = await prepareChat();
        const checkTarget = () => {
          if (!isIdle() || !isCurrent()) throw new Error('This video chat is no longer ready. Try again.');
        };
        checkTarget();
        await bindVoiceConversation(target.ready.binding.sessionId);
        checkTarget();
        setTarget(target);
      }
      await wake('hands_free');
      if (prepareChat && scope.current && !LIVE_STATES.has(latestState.current ?? 'idle')) {
        wakeDeadline.current = setTimeout(() => {
          setTarget(null);
          setError(current => current ?? START_FAILED);
        }, CHAT_WAKE_DEADLINE_MS);
      }
      return true;
    } catch (reason) {
      setTarget(null);
      throw reason;
    } finally {
      startPending.current = false;
      scopedStart.current = false;
      if (prepareChat) setPreparingChat(false);
    }
  }, [setTarget]);
  const start = useCallback(() => startCall(), [startCall]);

  const live = isLiveVoiceState(sessionState);
  const toggle = useCallback(async (prepareChat?: PrepareVoiceChat): Promise<void> => {
    if (live) return end();
    try {
      if (sessionState === 'idle') {
        if (await startCall(prepareChat)) setError((current) => current?.kind === START_FAILED.kind ? null : current);
      } else if (!prepareChat || sessionState === 'error') {
        await activate();
      }
    } catch {
      setError((current) => (current?.kind === 'microphone_permission' || current?.kind === 'voice_not_configured' || sessionState === 'error'
        ? current ?? START_FAILED : START_FAILED));
    }
  }, [activate, end, live, sessionState, startCall]);

  return {
    actions: { activate, start, end, release, retry, retryCall, dismissError, setMuted, toggle, chatBindingOwned, retargetChat },
    status: { error, liveSessionId, chatTarget, preparingChat, muted, sessionState, unavailable, live },
  };
}
