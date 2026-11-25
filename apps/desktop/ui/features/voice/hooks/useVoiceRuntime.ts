import { useCallback, useEffect, useRef, useState } from 'react';

import {
  cancel,
  endSession,
  releaseVoiceInput,
  retryVoice,
  setVoiceMuted,
  wake,
} from '../../../platform/tauri/voice.js';
import { getState } from '../../../platform/tauri/state.js';
import { voiceSettingsGet } from '../../../platform/tauri/voice-settings.js';
import type { ErrorPayload, SessionState } from '../../../platform/tauri/event-contract.js';
import { useCoreEvent } from '../../../components/hooks/index.js';
import { showErrorToast } from '../../../components/toast.js';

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

const END_FAILED: ErrorPayload = { kind: 'voice_end_failed', message: "Couldn't end the call. Try again.", transient: true };

export interface VoiceRuntimeStatus {
  error: ErrorPayload | null;
  liveSessionId: string | null;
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
  toggle: () => Promise<void>;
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
  const [liveSessionId, setLiveSessionId] = useState<string | null>(null);
  const liveIdRef = useRef<string | null>(null);
  const [error, setError] = useState<ErrorPayload | null>(null);
  const [muted, setMutedState] = useState(false);
  const startPending = useRef(false);
  const unavailable = error !== null
    && error.kind !== 'voice_input_boot'
    && error.kind !== 'microphone_permission'
    && error.kind !== END_FAILED.kind;

  useCoreEvent('error', setError);
  useCoreEvent('voice:muted', ({ muted: nextMuted }) => setMutedState(nextMuted));
  useCoreEvent('perms:changed', ({ microphone }) => {
    if (microphone === 'granted') setError((current) => (current?.kind === 'microphone_permission' ? null : current));
  });

  // Pull once on mount: a fast Voice Input Host boot failure broadcasts its error before
  // any window's listeners exist and tauri never replays it. Seed only if no
  // live event has moved us off idle yet, so a real transition always wins.
  // Prime the cached preferences, so the first call already knows whether replies are spoken.
  useEffect(() => {
    void voiceSettingsGet().catch(() => undefined);
  }, []);

  useEffect(() => {
    void getState().then(({ state, error: snapshotError, muted: snapshotMuted }) => {
      if (state) setSessionState((current) => (current === 'idle' ? state.state : current));
      if (snapshotError) setError((current) => current ?? snapshotError);
      setMutedState(snapshotMuted);
    }).catch(() => undefined);
  }, []);

  useCoreEvent('state:changed', (payload) => {
    const live = payload.session_id !== null && LIVE_STATES.has(payload.state);
    setSessionState(payload.state);
    if (live) onLiveSession();
    // Voice errors clear once capture returns to idle.
    if (payload.state === 'idle') setError(null);
    else if (live) setError((current) => (current?.kind === 'microphone_permission' ? null : current));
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
  // A hang up that fails leaves the call as it is, with its controls, and says so so it can be retried.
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

  const start = useCallback(async (): Promise<boolean> => {
    if (sessionState !== 'idle' || startPending.current) return false;
    startPending.current = true;
    try {
      await wake('hands_free');
      return true;
    } finally {
      startPending.current = false;
    }
  }, [sessionState]);

  const live = isLiveVoiceState(sessionState);
  const toggle = useCallback((): Promise<void> => (live ? end() : activate()), [live, end, activate]);

  return {
    actions: { activate, start, end, release, retry, retryCall, dismissError, setMuted, toggle },
    status: { error, liveSessionId, muted, sessionState, unavailable, live },
  };
}
