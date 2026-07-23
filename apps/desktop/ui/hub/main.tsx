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
import '../styles/index.css';
import { StrictMode, useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  cancel,
  emitHubReady,
  getState,
  isWindowFullscreen,
  onWindowResized,
  openHub,
  sendText,
  wake,
} from '../shared/ipc.js';
import type { ApprovalNeededPayload, ErrorPayload, SessionState } from '../shared/events.js';
import { useCoreEvent, useEmitOnceAfterPaint, usePerms } from '../shared/react/index.js';
import { ThemeProvider, useThemeMode } from '../shared/AppTheme.js';
import { useAuthView } from '../shared/auth/AuthPanel.js';
import { AuthHero } from '../onboarding/steps/AuthHero.js';
// The HITL card is window-agnostic (shared ipc.approve + events types only);
// it carries its own Tailwind utilities into both pages — only its Deny/Allow
// buttons keep per-window skins (#alerts button below in hub.css).
import { ApprovalGate } from '../shared/ApprovalGate.js';
import { Icon } from '@astryxdesign/core/Icon';
import { Sidebar } from './Sidebar';
import { WorkspaceTabs } from './WorkspaceTabs.js';
import { WorkspaceFileView } from './WorkspaceFileView.js';
import { HomePage } from './HomePage';
import { TurnLog } from './turnlog/TurnLog.js';
import { RightPanel } from './RightPanel';
import { PAGES, PermsPage, PlaceholderPage } from './Pages';
import { MemoryPage } from './MemoryPage';
import { ProfilePage } from './ProfilePage';
import type { WorkspaceMode } from './WorkspaceSwitcher';
import {
  getInitialWorkspace,
  getSampleFiles,
  type FileNode,
} from './workspace-model';
import {
  activateTab,
  addChatTab,
  bindChatSession,
  closeTab,
  createUntitledChat,
  initialWorkspaceTabs,
  openFileTab,
} from './workspace-tabs.js';
import { VoiceCluster } from '../shared/cluster/VoiceCluster.js';
import { CaptionBand } from '../shared/cluster/CaptionBand.js';
import { Composer } from '../shared/cluster/Composer.js';
import {
  BackGlyph,
  DarkModeGlyph,
  ForwardGlyph,
  LightModeGlyph,
  PanelToggleGlyph,
  SettingsGlyph,
  SidebarToggleGlyph,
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
      <h1 className="mb-1 font-display text-[26px] font-normal text-foreground">Settings</h1>
      <p className="mb-6 text-[13px] text-muted-foreground">Preferences and everything Vox knows.</p>
      <div className="flex flex-col overflow-hidden rounded-card border border-border">
        {items.map(([key, label, desc], i) => (
          <button
            key={key}
            onClick={() => onNavigate(key)}
            className={
              'flex items-center gap-3 px-4 py-3 text-left transition-colors duration-(--duration-fast) ' +
              'hover:bg-muted ' +
              (i > 0 ? 'border-t border-border' : '')
            }
          >
            <div className="flex flex-col">
              <span className="text-[14px] text-foreground">{label}</span>
              <span className="text-[12.5px] text-muted-foreground">{desc}</span>
            </div>
            <span className="ml-auto text-muted-foreground">›</span>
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
  /** Light/dark appearance, owned by ThemeProvider and toggled from the top bar. */
  const { mode: themeMode, toggle: toggleTheme } = useThemeMode();
  /** Which pane the user is looking at ('home', 'live', or a PAGES key). */
  const [route, setRoute] = useState('home');
  /** Top-level workspace mode (Work planning vs Code execution). Default Code —
   * the app opens straight into the execution/artifact surface. */
  const [mode, setMode] = useState<WorkspaceMode>('code');
  /** Local, in-memory workspace data (v1 shell — empty in the real app, sample
   * data under the browser design harness). See workspace-model.ts. */
  const [workspace] = useState(getInitialWorkspace);
  /** Right-panel file tree (sample under the harness, empty in the real app). */
  const [files] = useState(getSampleFiles);
  /** Dynamic chat/file tabs. The state helper guarantees one active tab. */
  const [workspaceTabs, setWorkspaceTabs] = useState(initialWorkspaceTabs);
  /** Chat awaiting the core id minted by sendText('', text). Stable across tab changes. */
  const pendingChatRef = useRef<string | null>(null);
  /** Right panel visibility (IDE file/terminal column). */
  const [rightPanel, setRightPanel] = useState(true);
  /** Right-panel width in px, driven by the drag-to-resize handle. */
  const [rightWidth, setRightWidth] = useState(328);
  /** Left command-rail width in px, driven by its right-edge resize handle. */
  const [sidebarWidth, setSidebarWidth] = useState(264);
  /** Left command-rail open/closed (top-strip toggle). */
  const [sidebarOpen, setSidebarOpen] = useState(true);
  // Native fullscreen hides the macOS traffic lights, so the top chrome drops
  // its 76px light-clearance and left-aligns its controls (flex-start).
  const [isFullscreen, setIsFullscreen] = useState(false);
  /** Voice thread the editor is pointed at (rail highlight + editor context).
   * Opens on the most-recently-active thread if any exist (null when empty). */
  const [activeThreadId, setActiveThreadId] = useState<string | null>(
    () =>
      [...workspace.threads].sort((a, b) => b.lastActive - a.lastActive)[0]?.id ?? null,
  );
  /** Latest FSM state (live-card accent). */
  const [sessState, setSessState] = useState<SessionState>('idle');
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
  /** Agent caption is transient canvas copy above the cluster, never in it. */
  const [capAgent, setCapAgent] = useState('');
  /** UI mute affordance; audio-device mute IPC is not yet part of the core. */
  const [muted, setMuted] = useState(false);
  /** Input mode for the live workspace: voice panel (default) or text composer. */
  const [voiceMode, setVoiceMode] = useState(true);
  /** Whether the voice cluster is docked in the IDE. Driven by dock:changed
   * (Hub focus/blur). Starts docked so the composer is present on open; the
   * shell flips it false when focus leaves (capsule undocks, overlay returns).
   * See the pill-docking decision record (hand-off illusion, approach B). */
  const [docked, setDocked] = useState(true);

  useCoreEvent('agent:approval_needed', setGate);
  useCoreEvent('error', setErr);
  useCoreEvent('stt:partial', (p) => setCapTranscript(p.text));
  useCoreEvent('stt:final', (p) => {
    setCapTranscript(p.text);
    window.setTimeout(() => setCapTranscript(''), 420);
  });
  useCoreEvent('agent:token', (p) => {
    if (!liveIdRef.current || p.session_id === liveIdRef.current) setCapAgent((text) => text + p.text);
  });
  useCoreEvent('session:reset', () => {
    setCapTranscript('');
    setCapAgent('');
  });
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

  // Track native fullscreen: seed once, then re-check on every resize (macOS
  // fires a resize when entering/leaving fullscreen). Unlisten on teardown.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    const sync = (): void => {
      void isWindowFullscreen().then(setIsFullscreen);
    };
    sync();
    void onWindowResized(sync).then((fn) => {
      unlisten = fn;
    });
    return () => unlisten?.();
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
    // Inline variables drive the two resizers. Remove a hidden column's inline
    // value so its data-attribute 0px fallback can collapse it completely.
    if (sidebarOpen) root.style.setProperty('--col-side', `${sidebarWidth}px`);
    else root.style.removeProperty('--col-side');
    if (showR) root.style.setProperty('--col-right', `${rightWidth}px`);
    else root.style.removeProperty('--col-right');
  }, [rightPanel, route, sidebarOpen, sidebarWidth, rightWidth]);

  /** Swap the content pane. `target`: 'live' | 'session:<id>' | a PAGES key.
   * Stored-session routes need a session store in the TS core (history note
   * above); until then a history row shows the live view's honest empty state
   * rather than pretending to have transcript data. */
  // --- navigation history (window back/forward) --------------------------------
  // A view = which route + which thread. We keep a browser-like history so the
  // top-strip arrows can walk backward/forward through visited views.
  const historyRef = useRef<{ stack: Array<{ route: string; threadId: string | null }>; index: number }>({
    stack: [{ route: 'home', threadId: activeThreadId }],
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
    if (live) setRoute((currentRoute) => (currentRoute === 'home' ? 'live' : currentRoute));
    if (p.state === 'listening' || p.state === 'ptt_capture') {
      setCapAgent('');
      setCapTranscript('');
    }
    // Gate clears when the turn moves ON from acting — never on entry, or a
    // gate that beat the 'acting' broadcast would be dropped (same rule as
    // the pill). Error payload clears once the core returns to idle.
    if (p.state !== 'acting') setGate(null);
    if (p.state === 'idle') setErr(null);
    if (live && p.session_id !== liveIdRef.current) {
      // New session started while the hub is up: point the transcript at it.
      liveIdRef.current = p.session_id;
      const pendingChatId = pendingChatRef.current;
      setWorkspaceTabs((current) => {
        const active = current.tabs.find((tab) => tab.id === current.activeId);
        const targetId = pendingChatId ??
          (active?.kind === 'chat' && active.sessionId === null ? active.id : null);
        return targetId ? bindChatSession(current, targetId, p.session_id!) : current;
      });
      pendingChatRef.current = null;
    } else if (!live && liveIdRef.current !== null && (p.state === 'idle' || p.state === 'error')) {
      liveIdRef.current = null;
    }
  });

  const isHome = route === 'home';
  const isLive = route === 'live';
  const pageSpec = PAGES[route];
  // Resolve the active thread + its repo for the editor breadcrumb/context.
  const activeThread = workspace.threads.find((t) => t.id === activeThreadId) ?? null;
  const activeRepo =
    workspace.repositories.find((r) => r.id === activeThread?.repoId) ?? null;
  const activeWorkspaceTab =
    workspaceTabs.tabs.find((tab) => tab.id === workspaceTabs.activeId) ?? workspaceTabs.tabs[0]!;
  const activeFile =
    activeWorkspaceTab.kind === 'file'
      ? files.find((file) => file.path === activeWorkspaceTab.path) ?? null
      : null;
  const activeFilePath = activeWorkspaceTab.kind === 'file' ? activeWorkspaceTab.path : undefined;

  /** Add a blank session tab and keep the workspace route visible. */
  const createChat = (): void => {
    setWorkspaceTabs(addChatTab);
    setRoute('live');
  };

  /** Close one tab. A pending, unsent chat must not receive a future core id. */
  const closeWorkspaceTab = (id: string): void => {
    if (pendingChatRef.current === id) pendingChatRef.current = null;
    setWorkspaceTabs((current) => closeTab(current, id));
  };

  /** Open/deduplicate a file tab from the right tree. */
  const openWorkspaceFile = (file: FileNode): void => {
    setWorkspaceTabs((current) => openFileTab(current, file));
    setRoute('live');
  };

  /** Route typed text to the active chat, creating one when a file is active. */
  const submitWorkspaceText = async (text: string): Promise<void> => {
    let chat = activeWorkspaceTab.kind === 'chat' ? activeWorkspaceTab : createUntitledChat();
    if (activeWorkspaceTab.kind === 'file') {
      setWorkspaceTabs((current) => ({
        tabs: [...current.tabs, chat],
        activeId: chat.id,
      }));
    }
    if (chat.sessionId === null) pendingChatRef.current = chat.id;
    try {
      await sendText(chat.sessionId ?? '', text);
    } catch (error) {
      if (pendingChatRef.current === chat.id) pendingChatRef.current = null;
      throw error;
    }
  };

  // Shared reading-column shell: session pane, static pages, and alerts all
  const workspaceTitle = activeWorkspaceTab.title;
  const windowTitle = isLive ? `${workspaceTitle} — Vox` : isHome ? 'Vox' : `${pageSpec?.title ?? 'Vox'} — Vox`;
  const showRight = rightPanel && isLive;
  return (
    <>
      {/* Cursor-inspired first chrome row. Empty space remains a native drag
          region; controls opt into pointer events and the title is centered
          against the window rather than either mutable side panel. */}
      <header
        className={
          'win-nav pointer-events-none fixed inset-x-0 top-0 z-[55] flex h-9 items-center border-b border-border bg-sidebar/95 pr-2 backdrop-blur-xl ' +
          (isFullscreen ? 'pl-2' : 'pl-[76px]')
        }
      >
        <div className="pointer-events-auto flex items-center gap-1">
          <button
            className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
            aria-label={sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
            onClick={() => setSidebarOpen((v) => !v)}
          >
            <Icon icon={SidebarToggleGlyph} size="sm" color="inherit" />
          </button>
          <span className="mx-1 h-4 w-px bg-border" />
          <button
            className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground disabled:opacity-25 disabled:hover:bg-transparent"
            aria-label="Back"
            disabled={!canBack}
            onClick={goBack}
          >
            <Icon icon={BackGlyph} size="sm" color="inherit" />
          </button>
          <button
            className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground disabled:opacity-25 disabled:hover:bg-transparent"
            aria-label="Forward"
            disabled={!canForward}
            onClick={goForward}
          >
            <Icon icon={ForwardGlyph} size="sm" color="inherit" />
          </button>
        </div>

        <div className="absolute left-1/2 max-w-[44vw] -translate-x-1/2 truncate text-center text-[12px] font-medium text-muted-foreground">
          {windowTitle}
        </div>

        <div className="pointer-events-auto ml-auto flex items-center gap-1">
          {isLive && (
            <button
              className={`flex h-7 w-7 items-center justify-center rounded-md transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground ${showRight ? 'bg-muted text-foreground' : 'text-muted-foreground'}`}
              aria-label="Toggle files panel"
              aria-pressed={showRight}
              onClick={() => setRightPanel((v) => !v)}
            >
              <Icon icon={PanelToggleGlyph} size="sm" color="inherit" />
            </button>
          )}
          <button
            className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
            aria-label={themeMode === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            title={themeMode === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            onClick={toggleTheme}
          >
            <Icon icon={themeMode === 'dark' ? LightModeGlyph : DarkModeGlyph} size="sm" color="inherit" />
          </button>
          <button
            className={`flex h-7 w-7 items-center justify-center rounded-md transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground ${route === 'settings' ? 'bg-muted text-foreground' : 'text-muted-foreground'}`}
            aria-label="Settings"
            onClick={() => navigate('settings')}
          >
            <Icon icon={SettingsGlyph} size="sm" color="inherit" />
          </button>
        </div>
      </header>

      {/* Column 1 — the command rail (Sidebar renders its own <aside>). */}
      <Sidebar
        mode={mode}
        onModeChange={setMode}
        workspace={workspace}
        activeThreadId={activeThreadId}
        activePage={isLive ? '' : route}
        width={sidebarWidth}
        onResizeWidth={setSidebarWidth}
        onNavigate={navigate}
      />

      {/* Column 2 — the editor: breadcrumb · tabs · artifacts · composer. */}
      <main id="content" className="relative flex min-h-0 flex-col bg-background">
        {isLive && (
          <WorkspaceTabs
            tabs={workspaceTabs.tabs}
            activeId={workspaceTabs.activeId}
            onActivate={(id) => setWorkspaceTabs((current) => activateTab(current, id))}
            onClose={closeWorkspaceTab}
            onNewChat={createChat}
          />
        )}
        {/* Home and workspace canvases occupy the same editor column. */}
        <section className="min-h-0 flex-1 overflow-y-auto" hidden={!isHome}>
          <HomePage
            workspace={workspace}
            onOpenProject={() => void openHub('live')}
            onOpenGitHub={() => void openHub('live')}
            onCreateTask={() => createChat()}
            onOpenProfile={() => navigate('profile')}
            onOpenThread={(id) => navigate(`thread:${id}`)}
          />
        </section>
        <section className="min-h-0 flex-1 overflow-hidden" hidden={!isLive}>
          {activeWorkspaceTab.kind === 'chat' ? (
            <div className="mx-auto h-full w-full max-w-[900px] px-8 pt-3">
              <TurnLog sessionId={activeWorkspaceTab.sessionId} state={sessState} />
            </div>
          ) : (
            <WorkspaceFileView path={activeWorkspaceTab.path} file={activeFile} />
          )}
        </section>
        <section className="min-h-0 flex-1 overflow-y-auto px-8 py-6" hidden={isHome || isLive}>
          <div className="mx-auto w-full max-w-[720px]">
            {route === 'settings' ? (
              <SettingsIndex onNavigate={navigate} />
            ) : route === 'profile' ? (
              <ProfilePage />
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
                className="error-banner my-2 flex items-center gap-2.5 rounded-card border border-danger/45 bg-card px-2.5 py-2"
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

        {/* Workspace-owned voice anchor: follows the center column as either
            side panel opens, closes, or resizes while the Hub has focus. */}
        {isLive && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex min-w-0 flex-col items-center px-4 pb-5 sm:px-6">
            <div
              className={
                'pointer-events-auto flex w-full max-w-[900px] min-w-0 flex-col items-center transition-[transform,opacity] duration-(--duration-dock) ease-emphasized ' +
                (docked ? 'translate-y-0 opacity-100' : 'pointer-events-none translate-y-[160%] opacity-0')
              }
              aria-hidden={!docked}
            >
              {voiceMode ? (
                <>
                  <CaptionBand
                    userText={capTranscript}
                    agentText={capAgent}
                    interruptible={sessState === 'speaking'}
                  />
                  <VoiceCluster
                    state={sessState}
                    muted={muted}
                    enablePttLock={docked}
                    onMuteChange={setMuted}
                    onActivate={() => void (sessState === 'idle' ? wake('hands_free') : cancel())}
                    onSubmitText={submitWorkspaceText}
                    onSwitchToText={() => setVoiceMode(false)}
                    onEscape={() => {
                      setCapTranscript('');
                      setCapAgent('');
                      setGate(null);
                    }}
                  />
                </>
              ) : (
                <Composer
                  onSubmitText={submitWorkspaceText}
                  onEnterVoice={() => setVoiceMode(true)}
                />
              )}
            </div>
          </div>
        )}
      </main>

      {/* Column 3 — files + terminal (hidden on narrow / non-workspace views). */}
      {showRight && (
        <RightPanel
          files={files}
          repo={activeRepo}
          activeFilePath={activeFilePath}
          onOpenFile={openWorkspaceFile}
          onResizeWidth={setRightWidth}
        />
      )}
    </>
  );
}

// --- mount -------------------------------------------------------------------------

// Fail loudly at boot if the skeleton is broken — a silently half-mounted hub
// would still ack hub:ready and strand the user on a blank window.
const el = document.getElementById('root');
if (!el) throw new Error('hub: #root missing');

/** Keep authentication in the currently visible Hub. A manual logout swaps
 * the entire workspace for the returning-user screen; it never leaves stale
 * account UI mounted underneath a second native window. */
function HubRoot(): React.JSX.Element {
  const auth = useAuthView();
  const signedIn = auth.phase === 'signed_in';

  if (signedIn) return <HubApp />;

  return (
    <main className="flex h-full flex-col px-11 pt-10 pb-10">
      <AuthHero
        active
        complete={false}
        context="returning"
        authView={auth}
        onComplete={() => undefined}
      />
    </main>
  );
}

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
    <ThemeProvider>
      <HubRoot />
    </ThemeProvider>
  </StrictMode>,
);
