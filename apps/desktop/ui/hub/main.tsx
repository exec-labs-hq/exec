/**
 * Hub window root — mounts <HubApp/> (sidebar + content pane) under React
 * StrictMode, routes between pages, and mirrors the core's event stream into
 * props for the components (report §5.3).
 * Why: the hub is a second, bigger face on the same brain; it renders the SAME
 * events the pill does — the streaming ones (agent:token, stt:partial,
 * agent:tool, inside SessionView) AND the two blocking ones
 * (agent:approval_needed, error — the #alerts strip below). The blocking pair
 * is mandatory here: while the hub is visible the core suppresses the pill
 * (main.rs apply_overlay_for_state early-returns), so this window is the ONLY
 * visible consumer — an unrendered gate parks the core on its approval
 * oneshot forever. Expanding a session (Flow F) therefore needs no data
 * handoff and never interrupts audio.
 * How it fits: core events → shared react hooks → HubApp state → components;
 * user intents → ipc wrappers; first painted frame → emitHubReady() → core
 * collapses the pill.
 * Perf: streaming transcript events are subscribed INSIDE SessionView and
 * audio:level inside WaveformView, so this root only re-renders on the
 * low-frequency events (state:changed, perms:changed, hub:navigate).
 */
// Tailwind utilities + @theme tokens; hub.css (residual chrome + keyframes +
// the shared-gate button skin) still loads via index.html <link>.
import '../styles/tailwind.css';
import { StrictMode, useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { collapseToPill, emitHubReady, getState } from '../shared/ipc.js';
import type { ApprovalNeededPayload, ErrorPayload, SessionState } from '../shared/events.js';
import { useCoreEvent, useEmitOnceAfterPaint, usePerms } from '../shared/react/index.js';
// The HITL card is window-agnostic (shared ipc.approve + events types only);
// it carries its own Tailwind utilities into both pages — only its Deny/Allow
// buttons keep per-window skins (#alerts button below in hub.css).
import { ApprovalGate } from '../overlay/faces/ApprovalGate';
import { Sidebar } from './Sidebar';
import { SessionView } from './SessionView';
import { Composer } from './Composer';
import { PAGES, PermsPage, PlaceholderPage } from './Pages';

// History note: turns live in the TS core sidecar (vox VoxSession), which
// runs one session per process — there is no stored multi-session list yet,
// so the sidebar renders only sessions witnessed on the live event stream
// ('session:list_updated' is reserved but never emitted; see
// src-tauri/src/sidecar/bridge.rs). A future session store in the TS core
// would feed real history rows here.

// --- live-state vocabulary -----------------------------------------------------

/** States that mean "a conversation is on foot" — everything except idle,
 * error, and backgrounded work (background sessions live in toasts, Flow D). */
const LIVE_STATES: ReadonlySet<SessionState> = new Set([
  'listening',
  'ptt_capture',
  'handsfree_locked',
  'thinking',
  'speaking',
  'acting',
]);

// --- app component ---------------------------------------------------------------

/** The whole hub: mirrored core snapshot in, rendered panes out. All state
 * here is a render input — the core owns every transition. */
function HubApp(): React.JSX.Element {
  /** Which pane the user is looking at ('live' or a PAGES key). */
  const [route, setRoute] = useState('live');
  /** Latest FSM state (live-card accent + composer's typing gate). */
  const [sessState, setSessState] = useState<SessionState>('idle');
  /** Session id while LIVE_STATES holds — shows/hides the sidebar live card. */
  const [liveCardId, setLiveCardId] = useState<string | null>(null);
  /** The live session as last broadcast; null between sessions. Cleared only
   * on idle/error (a backgrounded session keeps the composer attached). */
  const [liveSessionId, setLiveSessionId] = useState<string | null>(null);
  /** What the transcript points at; never reset to null mid-run, so an ended
   * session stays readable until the next one starts. */
  const [viewSessionId, setViewSessionId] = useState<string | null>(null);
  /** Sessions witnessed on the event stream (id → first-seen ts, kept stable). */
  const [sessions, setSessions] = useState<ReadonlyMap<string, number>>(() => new Map());
  // Ref mirror of liveSessionId: the event handler must compare against the
  // value it is about to replace without depending on render timing.
  const liveIdRef = useRef<string | null>(null);
  /** Permission snapshot held at window scope (not inside the perms page):
   * events that arrive while another page shows must not be lost. */
  const perms = usePerms();
  /** HITL gate — held at window scope like the pill holds it in <Pill/>: the
   * payload can precede (or race) the 'acting' broadcast, and the core is
   * BLOCKED on approve() from the moment it emits. */
  const [gate, setGate] = useState<ApprovalNeededPayload | null>(null);
  /** Error payload store; the banner shows while the FSM sits in 'error'. */
  const [err, setErr] = useState<ErrorPayload | null>(null);

  useCoreEvent('agent:approval_needed', setGate);
  useCoreEvent('error', setErr);

  // Pull once on mount: a fast sidecar-boot FAILURE broadcasts its error before
  // any window's listeners exist and tauri never replays it. Seed only if no
  // live event has moved us off idle yet, so a real transition always wins.
  useEffect(() => {
    void getState().then(({ state, error }) => {
      if (state) setSessState((cur) => (cur === 'idle' ? state.state : cur));
      if (error) setErr((cur) => cur ?? error);
    });
  }, []);

  // CRITICAL (Flow F handshake): the core shows this window FIRST and
  // collapses the pill only after this ack (main.rs once_any(EV_HUB_READY)) —
  // the zero-audio-gap rule: at no frame is neither face visible. The hook's
  // double-rAF paint fence + ref latch = "after first paint, exactly once".
  useEmitOnceAfterPaint(() => void emitHubReady());

  /** Swap the content pane. `target`: 'live' | 'session:<id>' | a PAGES key.
   * Stored-session routes need a session store in the TS core (history note
   * above); until then a history row shows the live view's honest empty state
   * rather than pretending to have transcript data. */
  const navigate = useCallback((target: string) => {
    setRoute(target.startsWith('session:') ? 'live' : target);
  }, []);

  // Core-driven deep links: `open_hub` callers pass a route (pill "Fix it" →
  // 'perms', toast click → 'session:<id>') and the core relays it here — the
  // invoke itself can't reach this webview.
  useCoreEvent('hub:navigate', (p) => navigate(p.page));

  useCoreEvent('state:changed', (p) => {
    const live = p.session_id !== null && LIVE_STATES.has(p.state);
    setSessState(p.state);
    setLiveCardId(live ? p.session_id : null);
    // Gate clears when the turn moves ON from acting — never on entry, or a
    // gate that beat the 'acting' broadcast would be dropped (same rule as
    // the pill). Error payload clears once the core returns to idle.
    if (p.state !== 'acting') setGate(null);
    if (p.state === 'idle') setErr(null);
    if (p.session_id !== null) {
      const id = p.session_id;
      const ts = Date.now();
      // Keep first-seen ts stable: an already-known id never re-buckets.
      setSessions((prev) => (prev.has(id) ? prev : new Map(prev).set(id, ts)));
    }
    if (live && p.session_id !== liveIdRef.current) {
      // New session started while the hub is up: point the transcript at it.
      liveIdRef.current = p.session_id;
      setLiveSessionId(p.session_id);
      setViewSessionId(p.session_id);
    } else if (!live && liveIdRef.current !== null && (p.state === 'idle' || p.state === 'error')) {
      liveIdRef.current = null;
      setLiveSessionId(null);
    }
  });

  const isLive = route === 'live';
  const pageSpec = PAGES[route];
  // Shared reading-column shell: session pane, static pages, and alerts all
  // center on the same 720px column so titles get room and lines stay short.
  const column = 'mx-auto w-full max-w-[720px]';
  return (
    <>
      {/* sidebar rail: fixed grid column (#root in hub.css); settings cluster
          sinks to the bottom via the nav's own mt-auto */}
      <aside id="side" className="sidebar flex flex-col gap-4 overflow-y-auto border-r border-stroke p-3">
        <Sidebar
          liveId={liveCardId}
          state={sessState}
          sessions={sessions}
          activePage={isLive ? '' : route}
          onNavigate={navigate}
          // Reverse Flow F — hand back to the pill (core hides this window and
          // re-broadcasts the snapshot, which is what re-shows the pill).
          onCollapse={() => void collapseToPill()}
        />
      </aside>
      {/* min-h-0 lets the transcript scroll instead of the window */}
      <main id="content" className="flex min-h-0 flex-col overflow-y-auto">
        {/* The session pane stays MOUNTED behind static pages (hidden attr,
            not unmount) — its event subscriptions must keep collecting the
            transcript while the user browses settings. The [hidden] guard in
            hub.css keeps that attribute beating these display utilities. */}
        <section
          id="page-session"
          className={`session-view min-h-0 flex-1 px-6 py-2 ${column}`}
          hidden={!isLive}
        >
          <SessionView sessionId={viewSessionId} />
        </section>
        <section id="page-static" className={`min-h-0 flex-1 px-6 py-2 ${column}`} hidden={isLive}>
          {route === 'perms' ? (
            <PermsPage perms={perms} />
          ) : pageSpec ? (
            <PlaceholderPage spec={pageSpec} />
          ) : null}
        </section>
        {/* Blocking surfaces — pill parity. The core hides the pill while this
            window shows, so the gate and error MUST render here; outside the
            route switch so they surface on every page, not just 'live'. */}
        <div id="alerts" className={`px-6 ${column}`}>
          {gate && <ApprovalGate key={gate.id} gate={gate} />}
          {sessState === 'error' && err && (
            <div
              className="error-banner my-2 flex items-center gap-2.5 rounded-card border border-danger/45 px-2.5 py-2"
              role="alert"
            >
              {/* message quoted exactly, never paraphrased (error rule) */}
              <span className="type-caption flex-1 text-danger">{err.message}</span>
              {/* button skin comes from #alerts button in hub.css — one rule
                  shared with the gate's Deny/Allow (see hub.css keep note) */}
              {err.fix_deeplink && (
                <button className="type-button" onClick={() => navigate('perms')}>
                  Open Settings
                </button>
              )}
            </div>
          )}
        </div>
        <footer
          id="composer-host"
          className={`composer border-t border-stroke px-6 pt-2 pb-4 ${column}`}
        >
          <Composer state={sessState} sessionId={liveSessionId} />
        </footer>
      </main>
    </>
  );
}

// --- mount -------------------------------------------------------------------------

// Fail loudly at boot if the skeleton is broken — a silently half-mounted hub
// would still ack hub:ready and strand the user on a blank window.
const el = document.getElementById('root');
if (!el) throw new Error('hub: #root missing');

// UI-only dev (`npm run dev`/`design`): no Tauri runtime, so seed the hub with a
// mock session and mount a toolbar that drives it — otherwise the admin panel
// renders empty in the browser. Same guard as the overlay; dynamic import +
// `import.meta.env.DEV` keep the harness out of the shipped bundle, and
// __TAURI_INTERNALS__ keeps it off under `make dev`/Tauri.
if (import.meta.env.DEV && !('__TAURI_INTERNALS__' in window)) {
  void import('./hub-dev-harness.js').then((m) => m.installHubDevControls());
}

createRoot(el).render(
  <StrictMode>
    <HubApp />
  </StrictMode>,
);
