/**
 * Floating overlay state owner for the shared VoiceCluster.
 *
 * The overlay and focused console render the same cluster. This component keeps
 * only window-lifetime event stores and cue edges; text stays in CaptionBand
 * above the text-free aura. `dock:changed` gives hold-to-lock to
 * exactly one surface, preventing duplicate lock_handsfree invokes.
 */
import { useEffect, useState, type JSX } from 'react';
import type {
  ApprovalNeededPayload,
  ErrorPayload,
  SessionState,
  StateChangedPayload,
} from '../shared/events.js';
import { useCoreEvent } from '../shared/react/index.js';
import { playCue } from '../shared/sounds.js';
import {
  backgroundCurrent,
  cancel,
  expandSession,
  openExecConsole,
  sendText,
} from '../shared/ipc.js';
import { VoiceCluster } from '../shared/cluster/VoiceCluster.js';
import { CaptionBand } from '../shared/cluster/CaptionBand.js';
import { ApprovalGate } from '../shared/ApprovalGate.js';
import { ToolRows } from './ToolRows.js';
import { useToolTheatre } from './useToolTheatre.js';

export interface PillProps {
  current: StateChangedPayload | null;
  prev: StateChangedPayload | null;
  initialError?: ErrorPayload | null;
}

const isHidden = (state: SessionState): boolean => state === 'idle' || state === 'background';

export function Pill({ current, prev, initialError = null }: PillProps): JSX.Element {
  const state: SessionState = current?.state ?? 'idle';
  const sessionId = current?.session_id ?? null;
  const shouldHide = isHidden(state);
  const [hidden, setHidden] = useState(shouldHide);
  const [transcript, setTranscript] = useState('');
  const [caption, setCaption] = useState('');
  const [gate, setGate] = useState<ApprovalNeededPayload | null>(null);
  const [err, setErr] = useState<ErrorPayload | null>(initialError);
  const [muted, setMuted] = useState(false);
  const [docked, setDocked] = useState(false);
  const [ambient, setAmbient] = useState(false);
  const toolRows = useToolTheatre(state === 'acting', sessionId);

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
  useCoreEvent('stt:partial', (payload) => {
    setTranscript(payload.text);
    setAmbient(false);
  });
  useCoreEvent('stt:final', (payload) => {
    setTranscript(payload.text);
    window.setTimeout(() => setTranscript(''), 420);
  });
  useCoreEvent('agent:token', (payload) => {
    if (payload.session_id === sessionId) setCaption((text) => text + payload.text);
  });
  useCoreEvent('agent:approval_needed', setGate);
  useCoreEvent('error', setErr);
  useCoreEvent('session:reset', () => {
    setTranscript('');
    setCaption('');
    setGate(null);
  });

  useEffect(() => {
    if (initialError) setErr((currentError) => currentError ?? initialError);
  }, [initialError]);

  useEffect(() => {
    // Hands-free and active capture must keep every control visible. Collapsing
    // controls here makes the lock transition look like icons are flickering.
    if (
      hidden ||
      docked ||
      transcript ||
      caption ||
      gate ||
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
  }, [caption, docked, gate, hidden, state, transcript]);

  useEffect(() => {
    if (!current) return;
    const previous = prev?.state ?? 'idle';
    if (shouldHide) {
      setTranscript('');
      setCaption('');
      setGate(null);
      setErr(null);
      return;
    }
    if (state !== 'acting') setGate(null);
    if (isHidden(previous)) playCue('wake');
    if (previous === 'ptt_capture' && state === 'thinking') playCue('send');
    if (state === 'handsfree_locked' && previous !== 'handsfree_locked') {
      // VoiceCluster owns the lock transition. Scaling the entire native panel
      // here made hotkey state changes look like layout displacement.
      playCue('lock');
    }
    if (state === 'error' && previous !== 'error') playCue('error');
    if ((state === 'listening' || state === 'ptt_capture') && state !== previous) {
      setCaption('');
      setTranscript('');
    }
  }, [current, prev, shouldHide, state]);

  const statusContent =
    state === 'error' && err ? (
      <div className="mb-2 flex max-w-[620px] items-center gap-2 rounded-xl border border-danger/35 bg-card/95 px-3 py-2 text-[12px] text-danger shadow-panel backdrop-blur-xl">
        <span className="min-w-0 flex-1 truncate">{err.message}</span>
        {err.fix_deeplink && <button onClick={() => void openExecConsole('perms')}>Open Settings</button>}
      </div>
    ) : gate ? (
      <div className="mb-2 w-[min(620px,calc(100vw-24px))]"><ApprovalGate key={gate.id} gate={gate} /></div>
    ) : state === 'acting' && toolRows.length ? (
      <div className="mb-2 w-[min(620px,calc(100vw-24px))] rounded-xl border border-border bg-card/95 p-2 shadow-panel backdrop-blur-xl">
        <ToolRows rows={toolRows.slice(-2)} />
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
        <CaptionBand
          userText={transcript}
          agentText={caption}
          surface="overlay"
          interruptible={state === 'speaking'}
          hidden={ambient}
        />
        <VoiceCluster
          state={state}
          ambient={ambient}
          surface="overlay"
          muted={muted}
          enablePttLock={!docked}
          onMuteChange={setMuted}
          onActivate={() => {
            if (state === 'speaking') void cancel();
            else if (sessionId) void expandSession(sessionId);
            else void openExecConsole('home');
          }}
          onSubmitText={(text) => void sendText(sessionId ?? '', text)}
          onEscape={() => {
            setTranscript('');
            setCaption('');
            setGate(null);
          }}
          extraControls={
            state === 'acting' ? (
              <button
                type="button"
                aria-label="Continue in background"
                className="flex h-9 w-9 items-center justify-center rounded-full border border-border-strong bg-card/90 text-[10px] text-muted-foreground shadow-panel hover:text-foreground"
                onClick={() => void backgroundCurrent()}
              >
                ↘
              </button>
            ) : null
          }
        />
      </div>
    </div>
  );
}
