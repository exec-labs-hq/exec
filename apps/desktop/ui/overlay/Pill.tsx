/**
 * Floating overlay state owner for the shared VoiceCluster.
 *
 * The overlay and focused console render the same cluster. This component keeps
 * only window-lifetime event stores and cue edges. `dock:changed` gives
 * hold-to-lock to exactly one surface, preventing duplicate lock_handsfree
 * invokes.
 */
import { useEffect, useState, type JSX } from 'react';
import type { ErrorPayload, SessionState, StateChangedPayload } from '../shared/events.js';
import { useCoreEvent } from '../shared/react/index.js';
import { playCue } from '../shared/sounds.js';
import {
  cancel,
  expandSession,
  getState,
  openExecConsole,
  retryVoice,
} from '../shared/ipc.js';
import { VoiceCluster } from '../shared/cluster/VoiceCluster.js';
import { setVoiceMuted } from '../shared/ipc.js';
import { errorMessage } from '../shared/operations.js';

export interface PillProps {
  current: StateChangedPayload | null;
  prev: StateChangedPayload | null;
  initialError?: ErrorPayload | null;
}

const isHidden = (state: SessionState): boolean => state === 'idle' || state === 'background';
const VOICE_UNAVAILABLE_MESSAGE = "Voice isn't available right now. You can keep using text.";

export function Pill({ current, prev, initialError = null }: PillProps): JSX.Element {
  const state: SessionState = current?.state ?? 'idle';
  const sessionId = current?.session_id ?? null;
  const shouldHide = isHidden(state);
  const [hidden, setHidden] = useState(shouldHide);
  const [err, setErr] = useState<ErrorPayload | null>(initialError);
  const [muted, setMuted] = useState(false);
  const [docked, setDocked] = useState(false);
  const [ambient, setAmbient] = useState(false);
  const voiceUnavailable = err?.message === VOICE_UNAVAILABLE_MESSAGE;

  useEffect(() => {
    if (state === 'background') {
      setHidden(true);
      return undefined;
    }
    if (state !== 'idle') {
      setHidden(false);
      return undefined;
    }
    // Match the native 650ms idle debounce. A quick Option release/re-press
    // keeps one painted panel instead of unmounting and flashing it back in.
    const timer = window.setTimeout(() => setHidden(true), 650);
    return () => window.clearTimeout(timer);
  }, [state]);

  useCoreEvent('dock:changed', (payload) => setDocked(payload.docked));
  useCoreEvent('voice:muted', ({ muted: next }) => setMuted(next));
  useCoreEvent('error', setErr);

  useEffect(() => {
    if (initialError) setErr((currentError) => currentError ?? initialError);
  }, [initialError]);

  useEffect(() => {
    void getState().then(({ muted: next }) => setMuted(next));
  }, []);

  useEffect(() => {
    // Hands-free and active capture must keep every control visible. Collapsing
    // controls here makes the lock transition look like icons are flickering.
    if (
      hidden ||
      docked ||
      state === 'listening' ||
      state === 'ptt_capture' ||
      state === 'handsfree_locked' ||
      state === 'acting' ||
      state === 'error'
    ) {
      setAmbient(false);
      return undefined;
    }
    const timer = window.setTimeout(() => setAmbient(true), 6_000);
    return () => window.clearTimeout(timer);
  }, [docked, hidden, state]);

  useEffect(() => {
    if (!current) return;
    const previous = prev?.state ?? 'idle';
    if (shouldHide) {
      setErr(null);
      return;
    }
    if (isHidden(previous)) playCue('wake');
    if (previous === 'ptt_capture' && state === 'thinking') playCue('send');
    if (state === 'handsfree_locked' && previous !== 'handsfree_locked') {
      // VoiceCluster owns the lock transition. Scaling the entire native panel
      // here made hotkey state changes look like layout displacement.
      playCue('lock');
    }
    if (state === 'error' && previous !== 'error') playCue('error');
  }, [current, prev, shouldHide, state]);

  const statusContent =
    state === 'error' && err ? (
      <div className="mb-2 flex max-w-[620px] items-center gap-2 rounded-card border border-danger/35 bg-card/95 px-3 py-2 text-[12px] text-danger shadow-panel backdrop-blur-xl">
        <span className="min-w-0 flex-1 truncate">{errorMessage(err)}</span>
        {voiceUnavailable && (
          <button type="button" className="type-button" onClick={() => void retryVoice()}>
            Try again
          </button>
        )}
        {err.fix_deeplink && <button onClick={() => void openExecConsole('perms')}>Open Settings</button>}
      </div>
    ) : null;

  return (
    <div
      data-state={state}
      hidden={hidden || docked}
      className="pill-shell group items-end justify-center pb-1"
    >
      <div className="flex h-full w-full min-w-0 flex-col items-center justify-end">
        {statusContent}
        <VoiceCluster
          state={state}
          sessionId={sessionId}
          ambient={ambient}
          surface="overlay"
          muted={muted}
          onMuteChange={(next) => {
            setMuted(next);
            void setVoiceMuted(next).catch(() => {
              // Do not leave a privacy control painted as changed when the
              // engine command was not accepted by the native boundary.
              setMuted((current) => (current === next ? !next : current));
            });
          }}
          onActivate={() => {
            if (state === 'error' && voiceUnavailable) void retryVoice();
            else if (state === 'speaking') void cancel();
            else if (sessionId) void expandSession(sessionId);
            else void openExecConsole('home');
          }}
          onOpenWork={() => void openExecConsole('work')}
          onEscape={() => undefined}
        />
      </div>
    </div>
  );
}
