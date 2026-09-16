import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';

import {
  cancel,
  releaseVoiceInput,
  retryVoice,
  setVoiceMuted,
  wake,
} from '../../../platform/tauri/voice.js';
import { getState } from '../../../platform/tauri/state.js';
import type { ErrorPayload, SessionState } from '../../../platform/tauri/event-contract.js';
import { useCoreEvent } from '../../../components/hooks/index.js';

const LIVE_STATES: ReadonlySet<SessionState> = new Set([
  'listening',
  'ptt_capture',
  'handsfree_locked',
  'thinking',
  'speaking',
  'acting',
]);

export interface VoiceRuntimeStatus {
  error: ErrorPayload | null;
  liveSessionId: string | null;
  muted: boolean;
  sessionState: SessionState;
  unavailable: boolean;
  voiceMode: boolean;
}

export interface VoiceRuntimeActions {
  activate: () => Promise<void>;
  release: () => Promise<void>;
  retry: () => Promise<void>;
  setMuted: (muted: boolean) => void;
  setVoiceMode: Dispatch<SetStateAction<boolean>>;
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
  const [voiceMode, setVoiceMode] = useState(false);
  const unavailable = error?.message === "Voice isn't available right now. You can keep using text.";

  useCoreEvent('error', setError);
  useCoreEvent('voice:muted', ({ muted: nextMuted }) => setMutedState(nextMuted));

  // Pull once on mount: a fast Voice Input Host boot failure broadcasts its error before
  // any window's listeners exist and tauri never replays it. Seed only if no
  // live event has moved us off idle yet, so a real transition always wins.
  useEffect(() => {
    void getState().then(({ state, error: snapshotError, muted: snapshotMuted }) => {
      if (state) setSessionState((current) => (current === 'idle' ? state.state : current));
      if (snapshotError) setError((current) => current ?? snapshotError);
      setMutedState(snapshotMuted);
    });
  }, []);

  useCoreEvent('state:changed', (payload) => {
    const live = payload.session_id !== null && LIVE_STATES.has(payload.state);
    setSessionState(payload.state);
    if (live) onLiveSession();
    // Voice errors clear once capture returns to idle.
    if (payload.state === 'idle') setError(null);
    if (live && payload.session_id !== liveIdRef.current) {
      liveIdRef.current = payload.session_id;
      setLiveSessionId(payload.session_id);
    } else if (!live && liveIdRef.current !== null && (payload.state === 'idle' || payload.state === 'error')) {
      liveIdRef.current = null;
      setLiveSessionId(null);
    }
  });

  const retry = useCallback(() => retryVoice(), []);
  const release = useCallback(() => releaseVoiceInput(), []);
  const setMuted = useCallback((nextMuted: boolean): void => {
    setMutedState(nextMuted);
    void setVoiceMuted(nextMuted).catch(() => {
      setMutedState((current) => (current === nextMuted ? !nextMuted : current));
    });
  }, []);
  const activate = useCallback((): Promise<void> => (
    sessionState === 'error' && unavailable
      ? retry()
      : sessionState === 'idle'
        ? wake('hands_free')
        : cancel()
  ), [retry, sessionState, unavailable]);

  return {
    actions: { activate, release, retry, setMuted, setVoiceMode },
    status: { error, liveSessionId, muted, sessionState, unavailable, voiceMode },
  };
}
