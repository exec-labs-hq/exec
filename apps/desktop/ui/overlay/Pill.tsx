/**
 * Pill.tsx — the face switcher: SessionState → one face component (S0–S8),
 * plus everything that outlives a single face: the four glow layers, the
 * hands-free floor (who is talking), the entry-edge ceremonies (wake cue,
 * lock pulse+ring+cue, send tick, error thud) and every streamed-event store
 * (error payload, stt transcript, agent caption, tool rows, HITL gate).
 * Why: faces mount/unmount per state, so anything two faces share — or that
 * must survive a face swap — has to live one level up, here. Crucially the
 * core emits payloads BEFORE their face is up: agent:token streams during
 * 'thinking' (before the 'speaking' face mounts), and the first agent:tool
 * row / approval gate fire right at (or before) the 'acting' broadcast.
 * Tauri never replays events, so only this never-unmounting component can
 * subscribe without losing them (missing the gate would park the core on its
 * approval oneshot forever).
 * How it fits: main.tsx (state:changed snapshot) → <Pill current prev/> →
 * glow spans + one face under #content. Static looks are Tailwind utilities
 * in className; overlay.css keeps only the retriggered ceremony animations
 * (.wake/.lock-pulse/.sweep/.face-in), which classList replays by name.
 * Perf: token/partial events re-render this small subtree at ~12–33 Hz —
 * fine; 30 Hz audio:level still never touches React state (waveform refs).
 */
import { useEffect, useRef, useState, type JSX } from 'react';
import type {
  ApprovalNeededPayload,
  ErrorPayload,
  SessionState,
  StateChangedPayload,
} from '../shared/events.js';
import { useCoreEvent } from '../shared/react/index.js';
import { playCue } from '../shared/sounds.js';
import { ActingFace, useToolTheatre } from './faces/ActingFace';
import { ConversationFace } from './faces/ConversationFace';
import { ErrorFace } from './faces/ErrorFace';
import { ListeningFace } from './faces/ListeningFace';
import { ThinkingFace } from './faces/ThinkingFace';

// --- vocabulary ---------------------------------------------------------------

/** Hands-free floor: who is talking right now. View-only mirror of tts/stt
 * events — the core still owns the actual duplex state. */
export type Floor = 'listen' | 'agent';

/** Glow layers (§4.2): who has the floor. Cross-faded 400ms, never cut. */
type Glow = 'listen' | 'agent' | 'act' | 'danger';

/** Per-layer halo: 22px soft shadow in the layer's accent at 55% (60% for
 * danger — red needs the extra push to read on dark wallpaper). Same
 * color-mix values the old .glow[data-glow] CSS used; arbitrary shadows
 * because the blur+alpha combination has no shadow token. */
const GLOW_SHADOW: Record<Glow, string> = {
  listen: 'shadow-[0_0_22px_1px_color-mix(in_srgb,var(--color-accent-listen)_55%,transparent)]',
  agent: 'shadow-[0_0_22px_1px_color-mix(in_srgb,var(--color-accent-agent)_55%,transparent)]',
  act: 'shadow-[0_0_22px_1px_color-mix(in_srgb,var(--color-accent-act)_55%,transparent)]',
  danger: 'shadow-[0_0_22px_1px_color-mix(in_srgb,var(--color-danger)_60%,transparent)]',
};

/** Snapshot pair from main.tsx; `prev` is the ref-mirrored transition edge. */
export interface PillProps {
  current: StateChangedPayload | null;
  prev: StateChangedPayload | null;
  /** Error pulled via get_state on mount — seeds the boot-failure face whose
   * `error` event fired before this webview could subscribe. null otherwise. */
  initialError?: ErrorPayload | null;
}

// --- helpers --------------------------------------------------------------------

/** Remove+reflow+re-add a class so its CSS animation restarts from frame 0.
 * Imperative on purpose: these nodes' React className is a CONSTANT string,
 * so React never rewrites the attribute on re-render and can't fight the
 * classList writes. (React only touches className when the prop changes.) */
function retrigger(node: HTMLElement | null, cls: string): void {
  if (!node) return;
  node.classList.remove(cls);
  void node.offsetWidth; // forced reflow — the only way to replay a CSS animation
  node.classList.add(cls);
}

/** S0/S9: nothing to render; the core hides the native window too. */
const isHidden = (s: SessionState): boolean => s === 'idle' || s === 'background';

// --- the switcher -----------------------------------------------------------------

/**
 * The overlay renderer. Draws exactly the state the core broadcast — it never
 * decides transitions — and forwards clicks back as ipc commands (in faces).
 */
export function Pill({ current, prev, initialError = null }: PillProps): JSX.Element {
  const state: SessionState = current?.state ?? 'idle';
  const sessionId = current?.session_id ?? null;
  const hidden = isHidden(state);

  const [floor, setFloor] = useState<Floor>('listen');
  // Error payload lives here, not in ErrorFace: the `error` event can land
  // before state:changed('error') mounts the face — store it regardless.
  // Seeded from the get_state pull so a boot failure whose event fired before
  // mount still shows its reason (a live `error` event overwrites it).
  const [err, setErr] = useState<ErrorPayload | null>(initialError);
  // Streamed-event stores (see file header): these payloads arrive while
  // their face is NOT mounted, so the faces render them from props.
  /** Last user turn: stt:partial rewrites it live (the sidecar emits no
   * stt:final); survives the per-turn thinking/speaking face swaps so the
   * hands-free re-lock still shows the last thing the user said. */
  const [transcript, setTranscript] = useState('');
  /** Streaming agent reply: every agent:token lands during 'thinking' (the
   * core finishes the LLM stream before broadcasting 'speaking'), so the
   * caption must be fully accumulated before ConversationFace ever mounts.
   * Reset at the next capture's entry edge (a fresh turn = a fresh reply). */
  const [caption, setCaption] = useState('');
  /** HITL gate: the core parks on a oneshot the instant it emits this — an
   * ActingFace-mounted listener would miss it and deadlock the turn. */
  const [gate, setGate] = useState<ApprovalNeededPayload | null>(null);
  /** Tool theatre rows — same mount-gap race as the gate (first 'running'
   * row fires with the 'acting' broadcast); leaving 'acting' resets. The
   * live session id gates which rows enter (Flow D — see useToolTheatre). */
  const toolRows = useToolTheatre(state === 'acting', sessionId);

  const pillRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const ringRef = useRef<HTMLSpanElement>(null);

  // --- floor steering (duplex) — glow here, waveform tint via prop -------------

  useCoreEvent('tts:playing', () => {
    if (state === 'handsfree_locked' || state === 'speaking') setFloor('agent');
  });
  useCoreEvent('stt:partial', (p) => {
    setTranscript(p.text); // live hypothesis — partials rewrite, never append
    // In duplex, user speech steals the floor back from the agent (barge-in).
    if (state === 'handsfree_locked') setFloor('listen');
  });
  // NB: no stt:final handler — the sidecar bridge never emits it (documented in
  // sidecar/bridge.rs). The caption is reset instead at the start of the next
  // capture (the entry-edge effect below), which is when a fresh reply begins.
  // Flow D guard: a backgrounded turn's detached pipeline keeps streaming
  // tokens after a new foreground session takes the board — only the live
  // session may append, or the old turn's words interleave into this caption.
  useCoreEvent('agent:token', (p) => {
    if (p.session_id === sessionId) setCaption((c) => c + p.text);
  });
  // One gate at a time: a new payload replaces any prior card.
  useCoreEvent('agent:approval_needed', setGate);
  useCoreEvent('tts:flushed', () => {
    // Ember returns only after ConversationFace's 120ms bar collapse (§10);
    // matching timers keep glow and bars flipping in the same frame.
    window.setTimeout(() => setFloor('listen'), 120);
  });
  useCoreEvent('error', setErr);
  // Onboarding finished → drop any practice transcript/caption this store held
  // (the pill is hidden then, but this guarantees no stale text on next show).
  useCoreEvent('session:reset', () => {
    setTranscript('');
    setCaption('');
  });

  // The get_state pull resolves after first render, so seed `err` when it lands
  // — but never clobber an error a live event already delivered.
  useEffect(() => {
    if (initialError) setErr((cur) => cur ?? initialError);
  }, [initialError]);

  // --- entry-edge ceremonies — once per state:changed event ---------------------

  useEffect(() => {
    if (!current) return;
    const prevState: SessionState = prev?.state ?? 'idle';
    if (hidden) {
      // S0: next summon must start from a blank face (faces already unmounted).
      setFloor('listen');
      setErr(null);
      setTranscript('');
      setCaption('');
      setGate(null);
      return;
    }
    // Gate clears when the turn moves ON from acting — never on entry: the
    // payload can beat the 'acting' broadcast to this webview (state pump
    // coalescing), and clearing at entry would drop a gate the core is
    // already blocked on. (Tool rows follow the same rule in useToolTheatre.)
    if (current.state !== 'acting') setGate(null);
    if (prevState !== current.state) retrigger(contentRef.current, 'face-in'); // 120ms cross-fade (§9)
    if (isHidden(prevState)) {
      retrigger(pillRef.current, 'wake'); // S2: scale .92→1 fade-in, --ease-wake
      playCue('wake');
    }
    if (prevState === 'ptt_capture' && current.state === 'thinking') playCue('send'); // Mode-1 commit
    if (current.state === 'handsfree_locked' && prevState !== 'handsfree_locked') {
      retrigger(pillRef.current, 'lock-pulse'); // 1.03 pulse — the mode change must be FELT
      retrigger(ringRef.current, 'sweep'); // 300ms ring sweep (the one >240ms motion)
      playCue('lock');
    }
    if (current.state === 'error' && prevState !== 'error') playCue('error');
    // State entries re-seat the floor; handsfree_locked keeps whoever had it.
    if (current.state === 'listening' || current.state === 'ptt_capture') {
      setFloor('listen');
      // A new capture = a fresh turn: drop the previous reply's caption. In
      // hands-free the pill never returns to idle (so the hidden reset never
      // runs), and the sidecar emits no stt:final — without this, successive
      // turns' captions would concatenate for the life of the locked session.
      if (prevState !== current.state) setCaption('');
    }
    if (current.state === 'speaking') setFloor('agent');
  }, [current, prev, hidden]);

  // Thinking/acting/error pin their glow regardless of floor (old setGlow calls).
  const glow: Glow =
    state === 'thinking' ? 'agent' : state === 'acting' ? 'act' : state === 'error' ? 'danger' : floor;

  return (
    <div
      id="pill"
      ref={pillRef}
      data-state={state}
      hidden={hidden}
      // group: children key the hover-reveal on the whole pill. The shell fills
      // the native overlay window exactly; no internal margin, so transparent
      // webview pixels never show as a backing rectangle. MUST be a constant
      // string: retrigger() appends .wake/.lock-pulse via classList.
      className="pill-shell group"
    >
      {/* lock ceremony ring (S4): invisible until retrigger() adds .sweep
          (overlay.css keyframes). Constant className — see retrigger(). */}
      <span
        id="lock-ring"
        ref={ringRef}
        aria-hidden="true"
        className={
          'pointer-events-none absolute -inset-[5px] rounded-[calc(var(--radius-full)+5px)] ' +
          'border-2 border-accent-agent/85 opacity-0'
        }
      />
      {/* the four glow layers (§4.2): 400ms opacity cross-fade, never a hard
          cut — all four stay mounted so the outgoing halo fades while the
          incoming one rises */}
      {(['listen', 'agent', 'act', 'danger'] as const).map((g) => (
        <span
          key={g}
          data-glow={g}
          aria-hidden="true"
          className={
            `pointer-events-none absolute inset-0 rounded-[inherit] transition-opacity ` +
            `duration-[400ms] ease-resize ${GLOW_SHADOW[g]} ` +
            (glow === g ? 'opacity-100' : 'opacity-0')
          }
        />
      ))}
      <div id="content" ref={contentRef}>
        {!hidden && (
          <Face
            state={state}
            sessionId={sessionId}
            floor={floor}
            err={err}
            transcript={transcript}
            caption={caption}
            gate={gate}
            toolRows={toolRows}
          />
        )}
      </div>
    </div>
  );
}

// --- state → face -----------------------------------------------------------------

/** One visible face per SessionState. Unmounting a face resets only its
 * private view state (timers, stagger animation); every streamed payload
 * comes down as a prop from Pill's stores, because those events can fire
 * while the face that shows them is not mounted (see file header). */
function Face({
  state,
  sessionId,
  floor,
  err,
  transcript,
  caption,
  gate,
  toolRows,
}: {
  state: SessionState;
  sessionId: string | null;
  floor: Floor;
  err: ErrorPayload | null;
  transcript: string;
  caption: string;
  gate: ApprovalNeededPayload | null;
  toolRows: ReturnType<typeof useToolTheatre>;
}): JSX.Element | null {
  switch (state) {
    case 'listening': // S2 waking — waveform only (face hides label/transcript)
    case 'ptt_capture': // S3 — ember capture with live transcript
      return <ListeningFace state={state} sessionId={sessionId} transcript={transcript} />;
    case 'handsfree_locked': // S4/S5 — full-duplex conversation
    case 'speaking': // S5-lite — periwinkle waveform + streaming caption
      return (
        <ConversationFace
          state={state}
          sessionId={sessionId}
          floor={floor}
          transcript={transcript}
          caption={caption}
        />
      );
    case 'thinking': // S6 — shimmer dots + stopwatch
      return <ThinkingFace state={state} sessionId={sessionId} />;
    case 'acting': // S7 — amber tool theatre + HITL gate
      return <ActingFace state={state} sessionId={sessionId} rows={toolRows} gate={gate} />;
    case 'error': // S8 — the pill becomes the error dialog
      return <ErrorFace state={state} sessionId={sessionId} err={err} />;
    default:
      return null;
  }
}
