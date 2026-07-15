/**
 * Hub window root — mounts <HubApp/> (sidebar + content pane) under React
 * StrictMode, routes between pages, and mirrors the core's event stream into
 * props for the components (report §5.3).
 * Why: the hub is a second, bigger face on the same brain; it renders the SAME
 * events the pill does — the streaming ones (agent:token, stt:partial,
 * agent:tool, inside SessionView) AND the two blocking ones
 * (agent:approval_needed, error — the #alerts strip below). The blocking pair
 * is mandatory here because the Hub is a full control surface too; an
 * unrendered gate can park the core on its approval oneshot forever.
 * Expanding a session therefore needs no data handoff and never interrupts
 * audio.
 * How it fits: core events → shared react hooks → HubApp state → components;
 * user intents → ipc wrappers; first painted frame → emitHubReady() for any
 * future synchronization.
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
import { Icon } from '@astryxdesign/core/Icon';
import { Sidebar } from './Sidebar';
import { WorkspaceEditor } from './WorkspaceEditor';
import { RightPanel } from './RightPanel';
import { PAGES, PermsPage, PlaceholderPage } from './Pages';
import { MemoryPage } from './MemoryPage';
import type { WorkspaceMode } from './WorkspaceSwitcher';
import { getInitialArtifacts, getInitialWorkspace, getSampleFiles } from './workspace-model';
import { Capsule, voiceStateOf } from '../overlay/Capsule';
import {
  BackGlyph,
  ForwardGlyph,
  NewGlyph,
  PanelToggleGlyph,
  SidebarToggleGlyph,
  ThreadsGlyph,
} from '../shared/icons';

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

// --- settings index --------------------------------------------------------------

/** Settings hub: the destinations moved OUT of the rail (Memory, Skills, Voice,
 * Tools & Perms) live here now, plus Profile. Keeps the rail clean while every
 * destination stays one click from the gear. */
function SettingsIndex({ onNavigate }: { onNavigate: (t: string) => void }): React.JSX.Element {
  const items: Array<[key: string, label: string, desc: string]> = [
    ['profile', 'Profile', 'Account, the name the agent calls you, model credentials.'],
    ['memory', 'Memory', 'What Vox remembers across sessions.'],
    ['skills', 'Skills', 'Installed capabilities and their permissions.'],
    ['voice', 'Voice & Audio', 'Devices, wake sensitivity, TTS voice.'],
    ['perms', 'Tools & Perms', 'Per-tool allow/ask/deny and OS permission health.'],
  ];
  return (
    <>
      <h1 className="mb-1 font-display text-[26px] font-normal text-text-primary">Settings</h1>
      <p className="mb-6 text-[13px] text-text-dim">Preferences and everything Vox knows.</p>
      <div className="flex flex-col overflow-hidden rounded-card border border-stroke">
        {items.map(([key, label, desc], i) => (
          <button
            key={key}
            onClick={() => onNavigate(key)}
            className={
              'flex items-center gap-3 px-4 py-3 text-left transition-colors duration-(--dur-fade) ' +
              'hover:bg-surface-raised ' +
              (i > 0 ? 'border-t border-stroke' : '')
            }
          >
            <div className="flex flex-col">
              <span className="text-[14px] text-text-primary">{label}</span>
              <span className="text-[12.5px] text-text-dim">{desc}</span>
            </div>
            <span className="ml-auto text-text-dim">›</span>
          </button>
        ))}
      </div>
    </>
  );
}

// --- app component ---------------------------------------------------------------

/** The whole hub: mirrored core snapshot in, rendered panes out. All state
 * here is a render input — the core owns every transition. */
function HubApp(): React.JSX.Element {
  /** Which pane the user is looking at ('live' or a PAGES key). */
  const [route, setRoute] = useState('live');
  /** Top-level workspace mode (Work planning vs Code execution). Default Code —
   * the app opens straight into the execution/artifact surface. */
  const [mode, setMode] = useState<WorkspaceMode>('code');
  /** Local, in-memory workspace data (v1 shell — empty in the real app, sample
   * data under the browser design harness). See workspace-model.ts. */
  const [workspace] = useState(getInitialWorkspace);
  /** Static artifacts (tasks/code) the editor renders; live panels use events. */
  const [artifacts] = useState(getInitialArtifacts);
  /** Right-panel file tree (sample under the harness, empty in the real app). */
  const [files] = useState(getSampleFiles);
  /** Right panel visibility (IDE file/terminal column). */
  const [rightPanel, setRightPanel] = useState(true);
  /** Right-panel width in px, driven by the drag-to-resize handle. */
  const [rightWidth, setRightWidth] = useState(328);
  /** Left command-rail open/closed (top-strip toggle). */
  const [sidebarOpen, setSidebarOpen] = useState(true);
  /** Voice thread the editor is pointed at (rail highlight + editor context).
   * Opens on the most-recently-active thread if any exist (null when empty). */
  const [activeThreadId, setActiveThreadId] = useState<string | null>(
    () =>
      [...workspace.threads].sort((a, b) => b.lastActive - a.lastActive)[0]?.id ?? null,
  );
  /** Latest FSM state (live-card accent). */
  const [sessState, setSessState] = useState<SessionState>('idle');
  /** Session id while LIVE_STATES holds — shows/hides the sidebar live card. */
  const [liveCardId, setLiveCardId] = useState<string | null>(null);
  /** What the transcript points at; never reset to null mid-run, so an ended
   * session stays readable until the next one starts. */
  const [viewSessionId, setViewSessionId] = useState<string | null>(null);
  // Tracks the live session id across events so the handler can detect a NEW
  // session (and re-point the transcript) without depending on render timing.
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
  /** Live transcription mirrored into the docked capsule (stt:partial rewrites
   * it; reset when the core resets). */
  const [capTranscript, setCapTranscript] = useState('');
  /** Whether the voice capsule is docked in the IDE. Driven by dock:changed
   * (Hub focus/blur). Starts docked so the composer is present on open; the
   * shell flips it false when focus leaves (capsule undocks, overlay returns).
   * See the pill-docking decision record (hand-off illusion, approach B). */
  const [docked, setDocked] = useState(true);

  useCoreEvent('agent:approval_needed', setGate);
  useCoreEvent('error', setErr);
  useCoreEvent('stt:partial', (p) => setCapTranscript(p.text));
  useCoreEvent('session:reset', () => setCapTranscript(''));
  useCoreEvent('dock:changed', (p) => setDocked(p.docked));

  // Pull once on mount: a fast sidecar-boot FAILURE broadcasts its error before
  // any window's listeners exist and tauri never replays it. Seed only if no
  // live event has moved us off idle yet, so a real transition always wins.
  useEffect(() => {
    void getState().then(({ state, error }) => {
      if (state) setSessState((cur) => (cur === 'idle' ? state.state : cur));
      if (error) setErr((cur) => cur ?? error);
    });
  }, []);

  // Mount signal for future Hub synchronization. Voice pill visibility is
  // independent of Hub visibility, so this no longer drives pill collapse.
  // The hook's double-rAF paint fence + ref latch = "after first paint,
  // exactly once".
  useEmitOnceAfterPaint(() => void emitHubReady());

  // Toggle the #root grid between 3-col (with right panel) and 2-col. #root is
  // static index.html markup, so we flip its data attribute imperatively.
  useEffect(() => {
    const root = document.getElementById('root');
    if (!root) return;
    const showR = rightPanel && route === 'live';
    root.dataset.rightpanel = showR ? 'on' : 'off';
    root.dataset.sidebar = sidebarOpen ? 'on' : 'off';
    // Inline --col-right drives the resizer; when the panel is hidden we drop
    // the inline value so the data-attr rule (0px) wins.
    if (showR) root.style.setProperty('--col-right', `${rightWidth}px`);
    else root.style.removeProperty('--col-right');
  }, [rightPanel, route, sidebarOpen, rightWidth]);

  /** Swap the content pane. `target`: 'live' | 'session:<id>' | a PAGES key.
   * Stored-session routes need a session store in the TS core (history note
   * above); until then a history row shows the live view's honest empty state
   * rather than pretending to have transcript data. */
  // --- navigation history (window back/forward) --------------------------------
  // A view = which route + which thread. We keep a browser-like history so the
  // top-strip arrows can walk backward/forward through visited views.
  const historyRef = useRef<{ stack: Array<{ route: string; threadId: string | null }>; index: number }>({
    stack: [{ route: 'live', threadId: activeThreadId }],
    index: 0,
  });
  // Version counter: bumping it re-renders so the arrows' enabled state updates.
  const [, setHistVer] = useState(0);

  /** Apply a view without touching history (used by back/forward). */
  const applyView = useCallback((v: { route: string; threadId: string | null }) => {
    setActiveThreadId(v.threadId);
    setRoute(v.route);
  }, []);

  const navigate = useCallback(
    (target: string) => {
      // Resolve the target into a concrete view. Opening a voice thread points
      // the editor at it; legacy 'session:<id>' keeps the current thread; a page
      // key routes the content pane and keeps the current thread.
      const h = historyRef.current;
      const cur = h.stack[h.index] ?? { route: 'live', threadId: null };
      let view: { route: string; threadId: string | null };
      if (target.startsWith('thread:')) {
        view = { route: 'live', threadId: target.slice('thread:'.length) };
      } else if (target.startsWith('session:')) {
        view = { route: 'live', threadId: cur.threadId };
      } else {
        view = { route: target, threadId: cur.threadId };
      }
      applyView(view);
      // Push onto history (truncating any forward entries), unless it's a no-op.
      if (view.route !== cur.route || view.threadId !== cur.threadId) {
        const stack = h.stack.slice(0, h.index + 1);
        stack.push(view);
        historyRef.current = { stack, index: stack.length - 1 };
        setHistVer((n) => n + 1);
      }
    },
    [applyView],
  );

  /** Walk history back/forward by one step. */
  const goBack = useCallback(() => {
    const h = historyRef.current;
    if (h.index <= 0) return;
    h.index -= 1;
    const v = h.stack[h.index];
    if (v) applyView(v);
    setHistVer((n) => n + 1);
  }, [applyView]);
  const goForward = useCallback(() => {
    const h = historyRef.current;
    if (h.index >= h.stack.length - 1) return;
    h.index += 1;
    const v = h.stack[h.index];
    if (v) applyView(v);
    setHistVer((n) => n + 1);
  }, [applyView]);
  const canBack = historyRef.current.index > 0;
  const canForward = historyRef.current.index < historyRef.current.stack.length - 1;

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
    if (live && p.session_id !== liveIdRef.current) {
      // New session started while the hub is up: point the transcript at it.
      liveIdRef.current = p.session_id;
      setViewSessionId(p.session_id);
    } else if (!live && liveIdRef.current !== null && (p.state === 'idle' || p.state === 'error')) {
      liveIdRef.current = null;
    }
  });

  const isLive = route === 'live';
  const pageSpec = PAGES[route];
  // Resolve the active thread + its repo for the editor breadcrumb/context.
  const activeThread = workspace.threads.find((t) => t.id === activeThreadId) ?? null;
  const activeRepo =
    workspace.repositories.find((r) => r.id === activeThread?.repoId) ?? null;
  const activeProject =
    workspace.projects.find((p) => p.id === activeRepo?.projectId) ?? null;
  // Shared reading-column shell: session pane, static pages, and alerts all
  const threadTitle = activeThread?.title ?? 'Untitled';
  const showRight = rightPanel && isLive;
  return (
    <>
      {/* Unified title bar (spans the whole window, above the columns): left
          sidebar toggle + back/forward, then the project breadcrumb, then the
          right-panel toggle on the far edge. pointer-events-none lets empty
          areas fall through to #drag-strip so the bar still drags the window;
          interactive children opt back in. Excluded from the full-height
          column rule via .win-nav. */}
      <header className="win-nav pointer-events-none fixed inset-x-0 top-0 z-[55] flex h-[34px] items-center gap-0.5 pl-[77px] pr-2">
        <button
          className="pointer-events-auto flex h-6 w-6 items-center justify-center rounded-md text-text-dim transition-colors duration-(--dur-fade) hover:bg-surface-raised hover:text-text-primary"
          aria-label={sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
          onClick={() => setSidebarOpen((v) => !v)}
        >
          <Icon icon={SidebarToggleGlyph} size="sm" color="secondary" />
        </button>
        <button
          className="pointer-events-auto flex h-6 w-6 items-center justify-center rounded-md text-text-dim transition-colors duration-(--dur-fade) hover:bg-surface-raised hover:text-text-primary disabled:opacity-30 disabled:hover:bg-transparent"
          aria-label="Back"
          disabled={!canBack}
          onClick={goBack}
        >
          <Icon icon={BackGlyph} size="sm" color="secondary" />
        </button>
        <button
          className="pointer-events-auto flex h-6 w-6 items-center justify-center rounded-md text-text-dim transition-colors duration-(--dur-fade) hover:bg-surface-raised hover:text-text-primary disabled:opacity-30 disabled:hover:bg-transparent"
          aria-label="Forward"
          disabled={!canForward}
          onClick={goForward}
        >
          <Icon icon={ForwardGlyph} size="sm" color="secondary" />
        </button>

        {/* Project breadcrumb — dot · repo › thread, in the SAME bar. */}
        {isLive && activeRepo && (
          <div className="ml-1.5 flex min-w-0 items-center gap-1.5">
            <span className="h-3.5 w-px bg-stroke" />
            <span
              className="ml-0.5 h-2 w-2 shrink-0 rounded-full"
              style={{ background: activeProject?.color ?? 'var(--color-accent-listen)' }}
            />
            <span className="shrink-0 text-[12.5px] text-text-primary">{activeRepo.name}</span>
            <span className="shrink-0 text-text-dim">›</span>
            <span className="truncate text-[12.5px] text-text-primary">{threadTitle}</span>
          </div>
        )}

        {/* Right-panel toggle on the far end of the same bar. */}
        {isLive && (
          <button
            className="pointer-events-auto ml-auto flex h-6 w-6 items-center justify-center rounded-md text-text-dim transition-colors duration-(--dur-fade) hover:bg-surface-raised hover:text-text-primary"
            aria-label="Toggle files panel"
            onClick={() => setRightPanel((v) => !v)}
          >
            <Icon icon={PanelToggleGlyph} size="sm" color="secondary" />
          </button>
        )}
      </header>

      {/* Column 1 — the command rail (Sidebar renders its own <aside>). */}
      <Sidebar
        mode={mode}
        onModeChange={setMode}
        workspace={workspace}
        activeThreadId={activeThreadId}
        liveId={liveCardId}
        state={sessState}
        activePage={isLive ? '' : route}
        onNavigate={navigate}
        onCollapse={() => void collapseToPill()}
      />

      {/* Column 2 — the editor: breadcrumb · tabs · artifacts · composer. */}
      <main id="content" className="relative flex min-h-0 flex-col bg-surface-base">
        {isLive && (
          <>
            {/* Tab bar (breadcrumb now lives in the unified title bar). */}
            <div className="flex h-10 shrink-0 items-center gap-1 border-b border-stroke px-3">
              <div className="flex items-center gap-2 border-b-2 border-text-primary px-2 py-2 text-[13px] text-text-primary">
                <Icon icon={ThreadsGlyph} size="xsm" color="primary" />
                {threadTitle}
              </div>
              <button
                className="rounded-md p-1.5 text-text-dim hover:bg-surface-raised hover:text-text-primary"
                aria-label="New tab"
                onClick={() => navigate('live')}
              >
                <Icon icon={NewGlyph} size="xsm" color="secondary" />
              </button>
            </div>
          </>
        )}
        {/* Content region (scrolls). Editor for the workspace, static pages
            otherwise. Bottom padding clears the docked composer. */}
        <section
          className="min-h-0 flex-1 overflow-y-auto px-8 pt-5 pb-40"
          hidden={!isLive}
        >
          <div className="mx-auto w-full max-w-[860px]">
            <WorkspaceEditor mode={mode} artifacts={artifacts} sessionId={viewSessionId} />
          </div>
        </section>
        <section className="min-h-0 flex-1 overflow-y-auto px-8 py-6" hidden={isLive}>
          <div className="mx-auto w-full max-w-[720px]">
            {route === 'settings' ? (
              <SettingsIndex onNavigate={navigate} />
            ) : route === 'memory' ? (
              <MemoryPage />
            ) : route === 'perms' ? (
              <PermsPage perms={perms} />
            ) : pageSpec ? (
              <PlaceholderPage spec={pageSpec} />
            ) : null}
          </div>
        </section>

        {/* Blocking surfaces (gate/error) — float above the composer. */}
        <div className="pointer-events-none absolute inset-x-0 bottom-[104px] z-30 px-8">
          <div className="pointer-events-auto mx-auto w-full max-w-[720px]">
            {gate && <ApprovalGate key={gate.id} gate={gate} />}
            {sessState === 'error' && err && (
              <div
                className="error-banner my-2 flex items-center gap-2.5 rounded-card border border-danger/45 bg-surface-elevated px-2.5 py-2"
                role="alert"
              >
                <span className="type-caption flex-1 text-danger">{err.message}</span>
                {err.fix_deeplink && (
                  <button className="type-button" onClick={() => navigate('perms')}>
                    Open Settings
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Docked voice composer — the signature capsule. Shown on the workspace
            view; slides down/out when focus leaves and the floating pill takes
            over (docking hand-off, approach B). Transform+opacity only. */}
        {isLive && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-6 pb-5">
            <div
              className={
                'pointer-events-auto mx-auto w-full max-w-[760px] transition-[transform,opacity] ' +
                'duration-(--dur-dock) ease-wake ' +
                (docked ? 'translate-y-0 opacity-100' : 'pointer-events-none translate-y-[160%] opacity-0')
              }
              aria-hidden={!docked}
            >
              <Capsule
                voice={voiceStateOf(sessState)}
                transcript={capTranscript}
                repo={activeRepo?.name}
                workspace="Personal"
                model="GPT-5.5"
              />
            </div>
          </div>
        )}
      </main>

      {/* Column 3 — files + terminal (hidden on narrow / non-workspace views). */}
      {showRight && (
        <RightPanel files={files} repo={activeRepo} onResizeWidth={setRightWidth} />
      )}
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
