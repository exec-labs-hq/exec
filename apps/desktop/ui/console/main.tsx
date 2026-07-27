/**
 * Exec Console window root — mounts <ExecConsoleApp/> (sidebar + content pane) under React
 * StrictMode, routes between pages, and mirrors the core's event stream into
 * props for the components (report §5.3).
 * Why: the console is a second, bigger face on the same brain; it renders the SAME
 * events the pill does — the streaming ones (agent:token, stt:partial,
 * agent:tool, inside SessionView) AND the two blocking ones
 * (agent:approval_needed, error — the #alerts strip below). The blocking pair
 * is mandatory here because the Exec Console is a full control surface too; an
 * unrendered gate can park the core on its approval oneshot forever.
 * Expanding a session therefore needs no data handoff and never interrupts
 * audio.
 * How it fits: core events → shared react hooks → ExecConsoleApp state → components;
 * user intents → ipc wrappers; first painted frame → emitConsoleReady() for any
 * future synchronization.
 * Perf: streaming transcript events are subscribed INSIDE SessionView and
 * audio:level inside WaveformView, so this root only re-renders on the
 * low-frequency events (state:changed, perms:changed, console:navigate).
 */
// Tailwind utilities + @theme tokens; console.css (residual chrome + keyframes +
// the shared-gate button skin) still loads via index.html <link>.
import '../styles/index.css';
import { StrictMode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  cancel,
  cancelOperation,
  startClone,
  closeCoreSession,
  emitConsoleReady,
  focusCoreSession,
  getFileMetadata,
  getGitFileAtBase,
  getRepositoryDefaults,
  getGitFileAtHead,
  getState,
  startCreateThreadWorktree,
  startArchiveThreadWorktree,
  isWindowFullscreen,
  loadConversation,
  loadWorkspace,
  listConversations,
  onWindowResized,
  openCoreSession,
  pickFolder,
  readWorkspaceFile,
  restartExec,
  releaseCoreVoice,
  quitExec,
  startRegisterRepository,
  deleteRepository,
  startScaffold,
  sendText,
  writeWorkspaceFile,
  waitForOperation,
  wake,
} from '../shared/ipc.js';
import type { ApprovalNeededPayload, ErrorPayload, SessionState } from '../shared/events.js';
import type { OperationSnapshot } from '../shared/operations.js';
import { conversationFailureDisposition, maySynchronizeConversation } from '../shared/conversation-recovery.js';
import { useCoreEvent, useEmitOnceAfterPaint, usePerms, useServiceHealth } from '../shared/react/index.js';
import { ThemeProvider, useThemeMode } from '../shared/AppTheme.js';
import { useAuthView } from '../shared/auth/AuthPanel.js';
import { AuthHero } from '../onboarding/steps/AuthHero.js';
// The HITL card is window-agnostic (shared ipc.approve + events types only);
// it carries its own Tailwind utilities into both pages — only its Deny/Allow
// buttons keep per-window skins (#alerts button below in console.css).
import { ApprovalGate } from '../shared/ApprovalGate.js';
import { Icon } from '@astryxdesign/core/Icon';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Sidebar } from './Sidebar';
import { WorkspaceTabs } from './WorkspaceTabs.js';
import { CodeEditor } from './editor/CodeEditor.js';
import { DiffView } from './editor/DiffView.js';
import { LargeFileView } from './editor/LargeFileView.js';
import { UnsupportedFileView } from './editor/UnsupportedFileView.js';
import { TerminalView } from './editor/TerminalView.js';
import { HomePage } from './HomePage';
import { WorkHomePage } from './WorkHomePage.js';
import { WorkRepositoryPage } from './WorkRepositoryPage.js';
import { CadenceProvider, useCadence } from './cadence/CadenceProvider.js';
import { CadenceSurface } from './cadence/CadenceSurface.js';
import { CadencePhaseStrip } from './cadence/CadencePhaseStrip.js';
import { parseCadenceRoute } from './cadence/cadence-model.js';
import { TurnLog } from './turnlog/TurnLog.js';
import { RightPanel } from './RightPanel';
import type { RepositoryAction } from './modals/RepositoryMenu.js';
import { OpenGitHubModal } from './modals/OpenGitHubModal.js';
import { QuickStartModal } from './modals/QuickStartModal.js';
import { ProgressModal } from './modals/ProgressModal.js';
import { ExecRecovery } from './ExecRecovery.js';
import { WorkCreateRepositoryModal } from './modals/WorkCreateRepositoryModal.js';
import { PAGES, PermsPage, PlaceholderPage } from './Pages';
import { MemoryPage } from './MemoryPage';
import { ProfilePage } from './ProfilePage';
import type { WorkspaceMode } from './WorkspaceSwitcher';
import {
  getInitialWorkspace,
  type ChangeEntry,
  type FileNode,
  type Repository,
} from './workspace-model';
import {
  createWorkId,
  emptyWorkState,
  workTargetKey,
  type WorkMessage,
  type WorkRepository,
} from './work-model.js';
import {
  activateTab,
  addChatTab,
  bindChatThread,
  closeTab,
  createUntitledChat,
  initialWorkspaceTabs,
  initialThreadWorkspaceTabs,
  openStoredChatTab,
  openDiffTab,
  openEditTab,
  openTerminalTab,
  getUnsavedWorkspaceChanges,
  updateDiffTab,
  updateEditTab,
  type ChatWorkspaceTab,
  type DiffWorkspaceTab,
  type EditWorkspaceTab,
  type UnsavedWorkspaceChange,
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

// History note: turns live in the TS core sidecar (exec ExecSession), which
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

/** Settings console: the destinations moved OUT of the rail (Memory, Skills, Voice,
 * Tools & Perms) live here now, plus Profile. Keeps the rail clean while every
 * destination stays one click from the gear. */
function SettingsIndex({ onNavigate }: { onNavigate: (t: string) => void }): React.JSX.Element {
  const items: Array<[key: string, label: string, desc: string]> = [
    ['profile', 'Profile', 'Account, the name the agent calls you, model credentials.'],
    ['memory', 'Memory', 'What Exec remembers across sessions.'],
    ['skills', 'Skills', 'Installed capabilities and their permissions.'],
    ['voice', 'Voice & Audio', 'Devices, wake sensitivity, TTS voice.'],
    ['perms', 'Tools & Perms', 'Per-tool allow/ask/deny and OS permission health.'],
  ];
  return (
    <>
      <h1 className="mb-1 font-display text-[26px] font-normal text-foreground">Settings</h1>
      <p className="mb-6 text-[13px] text-muted-foreground">Preferences and everything Exec knows.</p>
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

/** The whole console: mirrored core snapshot in, rendered panes out. All state
 * here is a render input — the core owns every transition. */
function ExecConsoleApp(): React.JSX.Element {
  /** Light/dark appearance, owned by ThemeProvider and toggled from the top bar. */
  const { mode: themeMode, toggle: toggleTheme } = useThemeMode();
  /** Which pane the user is looking at ('home', 'live', or a PAGES key). */
  const [route, setRoute] = useState('home');
  const isHome = route === 'home';
  const isLive = route === 'live';
  /** Top-level workspace mode (Work planning vs Code execution). Default Code —
   * the app opens straight into the execution/artifact surface. */
  const [mode, setMode] = useState<WorkspaceMode>('code');
  const [workState, setWorkState] = useState(emptyWorkState);
  const [activeWorkTarget, setActiveWorkTarget] = useState<string | null>(null);
  const [workCreateRepositoryOpen, setWorkCreateRepositoryOpen] = useState(false);
  const { state: cadenceState } = useCadence();
  /** SQLite-backed repository/thread metadata. The browser harness resolves the
   * same call from its in-memory fixture so both paths use one render flow. */
  const [workspace, setWorkspace] = useState(getInitialWorkspace);
  const [repositoryAction, setRepositoryAction] = useState<RepositoryAction | null>(null);
  const [repositoryFlowError, setRepositoryFlowError] = useState<string | null>(null);
  const [repositoryFlowBusy, setRepositoryFlowBusy] = useState(false);
  const [repositoryOperation, setRepositoryOperation] = useState<OperationSnapshot | null>(null);
  const [repositoryDefaultsRoot, setRepositoryDefaultsRoot] = useState('');
  const repositoryOperationRef = useRef<OperationSnapshot | null>(null);
  const [changesVersion, setChangesVersion] = useState(0);
  /** Dynamic chat/file tabs. The state helper guarantees one active tab. */
  const [workspaceTabs, setWorkspaceTabs] = useState(initialWorkspaceTabs);
  const workspaceTabsByThreadRef = useRef<Record<string, ReturnType<typeof initialWorkspaceTabs>>>({});
  const [composerTargetSessionId, setComposerTargetSessionId] = useState<string | null>(null);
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
  /** Voice thread the editor is pointed at after the user opens one. */
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  /** Latest FSM state (live-card accent). */
  const [sessState, setSessState] = useState<SessionState>('idle');
  // Tracks the live session id across events so the handler can detect a NEW
  // session (and re-point the transcript) without depending on render timing.
  const liveIdRef = useRef<string | null>(null);
  /** Permission snapshot held at window scope (not inside the perms page):
   * events that arrive while another page shows must not be lost. */
  const perms = usePerms();
  const { health, refresh, restartCore } = useServiceHealth();
  const coreUnavailable = health.core?.state === 'unavailable';
  const [conversationSyncFailed, setConversationSyncFailed] = useState(false);
  const [conversationRetry, setConversationRetry] = useState(0);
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
  const [voiceMode, setVoiceMode] = useState(false);
  /** Whether the voice cluster is docked in the IDE. Driven by dock:changed
   * (Exec Console focus/blur). Starts docked so the composer is present on open; the
   * shell flips it false when focus leaves (capsule undocks, overlay returns).
   * See the pill-docking decision record (hand-off illusion, approach B). */
  const [docked, setDocked] = useState(true);
  const composerDockRef = useRef<HTMLDivElement>(null);
  const [composerClearance, setComposerClearance] = useState({ height: 0, gap: 0 });

  useLayoutEffect(() => {
    const dock = composerDockRef.current;
    if (!dock || !isLive || mode !== 'code' || !docked) {
      setComposerClearance((current) => current.height === 0 && current.gap === 0 ? current : { height: 0, gap: 0 });
      return;
    }

    const measure = (): void => {
      const rootStyles = getComputedStyle(document.documentElement);
      const gapRem = Number.parseFloat(rootStyles.getPropertyValue('--docked-composer-gap'));
      const rootFontSize = Number.parseFloat(rootStyles.fontSize);
      const next = {
        height: Math.ceil(dock.getBoundingClientRect().height),
        gap: Number.isFinite(gapRem * rootFontSize) ? gapRem * rootFontSize : 0,
      };
      setComposerClearance((current) => current.height === next.height && current.gap === next.gap ? current : next);
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(dock);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [docked, isLive, mode, voiceMode]);


  useEffect(() => {
    if (!activeThreadId) return;
    workspaceTabsByThreadRef.current[activeThreadId] = workspaceTabs;
  }, [activeThreadId, workspaceTabs]);

  const openThreadWorkspace = useCallback((threadId: string, fresh = false): void => {
    setActiveThreadId(threadId);
    setWorkspaceTabs(fresh
      ? initialThreadWorkspaceTabs(threadId)
      : workspaceTabsByThreadRef.current[threadId] ?? initialThreadWorkspaceTabs(threadId));
    setRoute('live');
  }, []);

  useCoreEvent('agent:approval_needed', setGate);
  useCoreEvent('error', setErr);
  useCoreEvent('stt:partial', (p) => setCapTranscript(p.text));
  useCoreEvent('stt:final', (p) => {
    setCapTranscript(p.text);
    window.setTimeout(() => setCapTranscript(''), 420);
  });
  useCoreEvent('agent:token', (p) => {
    const active = workspaceTabs.tabs.find((tab) => tab.id === workspaceTabs.activeId);
    if (active?.kind === 'chat' && p.session_id === active.sessionId) {
      setCapAgent((text) => text + p.text);
    }
  });
  useCoreEvent('task:updated', (p) => {
    const chat = workspaceTabs.tabs.find(
      (tab) => tab.kind === 'chat' && tab.sessionId === p.session_id,
    );
    if (chat?.kind !== 'chat' || !chat.threadId) return;
    if (p.status === 'queued' || p.status === 'running') {
      setWorkspace((current) => ({
        ...current,
        threads: current.threads.map((thread) =>
          thread.id === chat.threadId ? { ...thread, queued: p.status === 'queued' } : thread,
        ),
      }));
      return;
    }
    if (p.status !== 'done') return;
    const active = workspaceTabs.tabs.find((tab) => tab.id === workspaceTabs.activeId);
    if (active?.kind === 'chat' && active.sessionId === p.session_id) return;
    setWorkspace((current) => ({
      ...current,
      threads: current.threads.map((thread) =>
        thread.id === chat.threadId ? { ...thread, queued: false, activity: true } : thread,
      ),
    }));
  });
  useCoreEvent('session:reset', () => {
    setCapTranscript('');
    setCapAgent('');
  });
  useCoreEvent('dock:changed', (p) => setDocked(p.docked));

  useEffect(() => {
    let active = true;
    void loadWorkspace()
      .then((stored) => {
        if (active) setWorkspace(stored);
      })
      .catch(() => setRepositoryFlowError('Repositories could not be loaded. Try again.'));
    void getRepositoryDefaults()
      .then((defaults) => {
        if (active) setRepositoryDefaultsRoot(defaults.repositoriesRoot);
      })
      .catch(() => setRepositoryFlowError('Repository defaults could not be loaded. Try again.'));
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!activeThreadId) return;
    setWorkspace((current) => ({
      ...current,
      threads: current.threads.map((thread) =>
        thread.id === activeThreadId && thread.activity ? { ...thread, activity: false } : thread,
      ),
    }));
  }, [activeThreadId]);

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

  // Mount signal for future Exec Console synchronization. Voice pill visibility is
  // independent of Exec Console visibility, so this no longer drives pill collapse.
  // The hook's double-rAF paint fence + ref latch = "after first paint,
  // exactly once".
  useEmitOnceAfterPaint(() => void emitConsoleReady());

  // Toggle the #root grid between 3-col (with right panel) and 2-col. #root is
  // static index.html markup, so we flip its data attribute imperatively.
  useEffect(() => {
    const root = document.getElementById('root');
    if (!root) return;
    const showR = mode === 'code' && rightPanel && route === 'live';
    root.dataset.rightpanel = showR ? 'on' : 'off';
    root.dataset.sidebar = sidebarOpen ? 'on' : 'off';
    // Inline variables drive the two resizers. Remove a hidden column's inline
    // value so its data-attribute 0px fallback can collapse it completely.
    if (sidebarOpen) root.style.setProperty('--col-side', `${sidebarWidth}px`);
    else root.style.removeProperty('--col-side');
    if (showR) root.style.setProperty('--col-right', `${rightWidth}px`);
    else root.style.removeProperty('--col-right');
  }, [mode, rightPanel, route, sidebarOpen, sidebarWidth, rightWidth]);

  /** Swap the content pane. `target`: 'live' | 'session:<id>' | a PAGES key.
   * Stored-session routes need a session store in the TS core (history note
   * above); until then a history row shows the live view's honest empty state
   * rather than pretending to have transcript data. */
  // --- navigation history (window back/forward) --------------------------------
  // A view = which route + which thread. Each mode keeps its own browser-like
  // history whose first entry is that mode's home page, so walking back always
  // bottoms out on Home instead of crossing into the other mode's surfaces.
  type NavView = { route: string; threadId: string | null };
  type NavHistory = { stack: NavView[]; index: number };
  const historiesRef = useRef<Record<WorkspaceMode, NavHistory>>({
    code: { stack: [{ route: 'home', threadId: activeThreadId }], index: 0 },
    work: { stack: [{ route: 'home', threadId: null }], index: 0 },
  });
  const historyFor = useCallback(
    (target: WorkspaceMode): NavHistory => historiesRef.current[target],
    [],
  );
  // Version counter: bumping it re-renders so the arrows' enabled state updates.
  const [, setHistVer] = useState(0);

  /** Apply a view without touching history (used by back/forward). */
  const applyView = useCallback((v: { route: string; threadId: string | null }) => {
    setActiveThreadId(v.threadId);
    if (v.threadId) {
      setWorkspaceTabs(workspaceTabsByThreadRef.current[v.threadId] ?? initialThreadWorkspaceTabs(v.threadId));
    }
    setRoute(v.route);
  }, []);

  const navigate = useCallback(
    (target: string) => {
      // Resolve the target into a concrete view. Opening a voice thread points
      // the editor at it; legacy 'session:<id>' keeps the current thread; a page
      // key routes the content pane and keeps the current thread.
      const h = historyFor(mode);
      const cur = h.stack[h.index] ?? { route: 'live', threadId: null };
      let view: NavView;
      if (target.startsWith('thread:')) {
        view = { route: 'live', threadId: target.slice('thread:'.length) };
      } else if (target.startsWith('session:')) {
        view = { route: 'live', threadId: cur.threadId };
      } else {
        view = { route: target, threadId: cur.threadId };
      }
      if (target.startsWith('thread:') && view.threadId) {
        openThreadWorkspace(view.threadId);
      } else {
        applyView(view);
      }
      // Push onto history (truncating any forward entries), unless it's a no-op.
      if (view.route !== cur.route || view.threadId !== cur.threadId) {
        const stack = h.stack.slice(0, h.index + 1);
        stack.push(view);
        historiesRef.current[mode] = { stack, index: stack.length - 1 };
        setHistVer((n) => n + 1);
      }
    },
    [applyView, historyFor, mode, openThreadWorkspace],
  );

  // Switching Code <-> Work is a full context switch: land on that mode's home
  // page and drop any Code-only surface (cadence, live workspace) so the whole
  // window changes, not just the sidebar.
  const handleModeChange = useCallback(
    (next: WorkspaceMode) => {
      if (next === mode) return;
      setMode(next);
      // Each mode owns its history and always starts from its own home page.
      historiesRef.current[next] = { stack: [{ route: 'home', threadId: null }], index: 0 };
      applyView({ route: 'home', threadId: null });
      setHistVer((n) => n + 1);
    },
    [applyView, mode],
  );

  /** Walk the active mode's history back/forward by one step. */
  const goBack = useCallback(() => {
    const h = historyFor(mode);
    if (h.index <= 0) return;
    h.index -= 1;
    const v = h.stack[h.index];
    if (v) applyView(v);
    setHistVer((n) => n + 1);
  }, [applyView, historyFor, mode]);
  const goForward = useCallback(() => {
    const h = historyFor(mode);
    if (h.index >= h.stack.length - 1) return;
    h.index += 1;
    const v = h.stack[h.index];
    if (v) applyView(v);
    setHistVer((n) => n + 1);
  }, [applyView, historyFor, mode]);
  const activeHistory = historiesRef.current[mode];
  const canBack = activeHistory.index > 0;
  const canForward = activeHistory.index < activeHistory.stack.length - 1;

  // Core-driven deep links: `open_exec_console` callers pass a route (pill "Fix it" ->
  // 'perms', toast click -> 'session:<id>') and the core relays it here -
  // the invoke itself can't reach this webview.
  useCoreEvent('console:navigate', (p) => navigate(p.page));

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
      liveIdRef.current = p.session_id;
    } else if (!live && liveIdRef.current !== null && (p.state === 'idle' || p.state === 'error')) {
      liveIdRef.current = null;
    }
  });

  const runRepositoryOperation = async <T,>(accepted: OperationSnapshot<T>): Promise<T> => {
    repositoryOperationRef.current = accepted;
    setRepositoryOperation(accepted);
    try {
      return await waitForOperation(accepted, (progress) => {
        repositoryOperationRef.current = progress;
        setRepositoryOperation(progress);
      });
    } finally {
      repositoryOperationRef.current = null;
      setRepositoryOperation(null);
    }
  };

  const cancelCurrentRepositoryOperation = async (): Promise<void> => {
    const current = repositoryOperationRef.current;
    if (current) await cancelOperation(current.id);
  };

  const openRepositoryWithThread = async (repository: Repository): Promise<void> => {
    const existing = workspace.threads
      .filter((thread) => thread.repositoryId === repository.id)
      .sort((a, b) => b.lastActive - a.lastActive)[0];
    const thread = existing ?? await runRepositoryOperation(await startCreateThreadWorktree(repository.id, ''));
    setWorkspace((current) => ({
      ...current,
      repositories: [repository, ...current.repositories.filter((item) => item.id !== repository.id)],
      threads: [thread, ...current.threads.filter((item) => item.id !== thread.id)],
    }));
    openThreadWorkspace(thread.id, !existing);
  };

  const openLocalRepository = async (): Promise<void> => {
    setRepositoryFlowError(null);
    const path = await pickFolder('Open repository');
    if (!path) return;
    setRepositoryFlowBusy(true);
    try {
      await openRepositoryWithThread(await runRepositoryOperation(await startRegisterRepository(path)));
    } catch (error) {
      if (!(error instanceof Error && error.name === 'cancelled')) {
        setRepositoryFlowError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      setRepositoryFlowBusy(false);
    }
  };

  const createThread = async (repositoryId: string): Promise<void> => {
    setRepositoryFlowBusy(true);
    setRepositoryFlowError(null);
    try {
      const thread = await runRepositoryOperation(await startCreateThreadWorktree(repositoryId, ''));
      setWorkspace((current) => ({ ...current, threads: [thread, ...current.threads] }));
      openThreadWorkspace(thread.id, true);
    } catch (error) {
      if (!(error instanceof Error && error.name === 'cancelled')) {
        setRepositoryFlowError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      setRepositoryFlowBusy(false);
    }
  };

  const removeThread = async (threadId: string): Promise<void> => {
    const thread = workspace.threads.find((item) => item.id === threadId);
    if (!thread || !window.confirm(`Archive "${thread.title}" and remove its active worktree folder?`)) return;
    try {
      const threadTabs = (workspaceTabsByThreadRef.current[threadId] ?? (activeThreadId === threadId ? workspaceTabs : null))?.tabs ?? [];
      const sessionIds = new Set(
        threadTabs.flatMap((tab) => tab.kind === 'chat' && tab.sessionId ? [tab.sessionId] : []),
      );
      for (const sessionId of sessionIds) void closeCoreSession(sessionId);
      if (activeThreadId === threadId) void releaseCoreVoice();

      await runRepositoryOperation(await startArchiveThreadWorktree(threadId));
      const remaining = workspace.threads.filter((item) => item.id !== threadId);
      setWorkspace((current) => ({ ...current, threads: current.threads.filter((item) => item.id !== threadId) }));
      delete workspaceTabsByThreadRef.current[threadId];
      const repositoryHasThreadsLeft = remaining.some((item) => item.repositoryId === thread.repositoryId);
      if (activeThreadId === threadId) setActiveThreadId(remaining[0]?.id ?? null);
      if (!repositoryHasThreadsLeft) navigate('home');
    } catch (error) {
      if (!(error instanceof Error && error.name === 'cancelled')) {
        setRepositoryFlowError(error instanceof Error ? error.message : String(error));
      }
    }
  };

  const handleDeleteRepository = async (repositoryId: string): Promise<void> => {
    const repository = workspace.repositories.find((item) => item.id === repositoryId);
    if (!repository || !window.confirm(`Delete "${repository.name}" and all its work trees?`)) return;
    try {
      const removedThreadIds = new Set(
        workspace.threads
          .filter((thread) => thread.repositoryId === repositoryId)
          .map((thread) => thread.id),
      );
      await deleteRepository(repositoryId);

      // Release every live chat owned by the deleted repository before its
      // worktree roots disappear. The UI never retains tabs for a deleted path.
      const repositoryTabs = [
        workspaceTabs,
        ...Object.entries(workspaceTabsByThreadRef.current)
          .filter(([threadId]) => removedThreadIds.has(threadId))
          .map(([, tabs]) => tabs),
      ].flatMap((tabs) => tabs.tabs);
      const repositorySessionIds = new Set(
        repositoryTabs.flatMap((tab) => tab.kind === 'chat' && tab.sessionId ? [tab.sessionId] : []),
      );
      for (const sessionId of repositorySessionIds) void closeCoreSession(sessionId);
      void releaseCoreVoice();
      for (const threadId of removedThreadIds) delete workspaceTabsByThreadRef.current[threadId];

      setWorkspace((current) => ({
        ...current,
        repositories: current.repositories.filter((item) => item.id !== repositoryId),
        threads: current.threads.filter((item) => item.repositoryId !== repositoryId),
      }));
      setActiveThreadId(null);
      setComposerTargetSessionId(null);
      setWorkspaceTabs(initialWorkspaceTabs());
      setRoute('home');
    } catch (error) {
      setRepositoryFlowError(error instanceof Error ? error.message : String(error));
    }
  };

  const handleRepositoryAction = (action: RepositoryAction): void => {
    if (action === 'open') {
      void openLocalRepository();
      return;
    }
    setRepositoryAction(action);
  };

  const openWorkTarget = (target: string): void => {
    setMode('work');
    setActiveWorkTarget(target);
    setRoute('live');
  };

  const createWorkRepository = (input: { name: string; category: string }): void => {
    const repository: WorkRepository = {
      id: createWorkId('work-repository'),
      name: input.name,
      category: input.category,
      updatedAt: Date.now(),
    };
    const target = workTargetKey('repository', repository.id);
    const welcome: WorkMessage = {
      id: createWorkId('work-message'),
      role: 'assistant',
      content: `Created “${repository.name}”. Tell me what you want to organize or make progress on first.`,
      createdAt: Date.now(),
    };
    setWorkState((current) => ({
      ...current,
      repositories: [repository, ...current.repositories],
      messagesByTarget: { ...current.messagesByTarget, [target]: [welcome] },
    }));
    setWorkCreateRepositoryOpen(false);
    openWorkTarget(target);
  };

  const createWorkTask = (title = 'New Task', repositoryId: string | null = null): string => {
    const task = { id: createWorkId('work-task'), title, repositoryId, updatedAt: Date.now() };
    const target = workTargetKey('task', task.id);
    setWorkState((current) => ({
      ...current,
      tasks: [task, ...current.tasks],
      messagesByTarget: { ...current.messagesByTarget, [target]: [] },
    }));
    openWorkTarget(target);
    return target;
  };

  const submitWorkPrompt = (text: string, target = activeWorkTarget): void => {
    const repositoryId = target?.startsWith('repository:') ? target.slice('repository:'.length) : null;
    const resolvedTarget = repositoryId
      ? createWorkTask(text.slice(0, 44) || 'New Task', repositoryId)
      : target ?? createWorkTask(text.slice(0, 44) || 'New Task');
    const createdAt = Date.now();
    const userMessage: WorkMessage = { id: createWorkId('work-message'), role: 'user', content: text, createdAt };
    const assistantMessage: WorkMessage = {
      id: createWorkId('work-message'),
      role: 'assistant',
      content: 'Dummy response: I’ve captured this and sketched the next step. In the real flow this will become the Work agent response.',
      createdAt: createdAt + 1,
    };
    setWorkState((current) => ({
      ...current,
      tasks: current.tasks.map((task) =>
        resolvedTarget === workTargetKey('task', task.id) ? { ...task, title: task.title === 'New Task' ? text.slice(0, 56) || task.title : task.title, updatedAt: createdAt } : task,
      ),
      repositories: current.repositories.map((repository) =>
        resolvedTarget === workTargetKey('repository', repository.id) ? { ...repository, updatedAt: createdAt } : repository,
      ),
      messagesByTarget: {
        ...current.messagesByTarget,
        [resolvedTarget]: [...(current.messagesByTarget[resolvedTarget] ?? []), userMessage, assistantMessage],
      },
    }));
    openWorkTarget(resolvedTarget);
  };

  const cadenceRoute = parseCadenceRoute(route);
  const pageSpec = PAGES[route];
  // Resolve the active thread directly to its repository (no Repository entity).
  const activeThread = workspace.threads.find((t) => t.id === activeThreadId) ?? null;
  const activeRepository =
    workspace.repositories.find((repository) => repository.id === activeThread?.repositoryId) ?? null;
  const activeWorkspaceTab =
    workspaceTabs.tabs.find((tab) => tab.id === workspaceTabs.activeId) ?? workspaceTabs.tabs[0]!;
  const activeFilePath =
    activeWorkspaceTab.kind === 'edit' || activeWorkspaceTab.kind === 'diff'
      ? activeWorkspaceTab.path
      : undefined;
  const composerChatTabs = workspaceTabs.tabs.filter(
    (tab): tab is ChatWorkspaceTab =>
      tab.kind === 'chat' && tab.threadId === activeThreadId && !!tab.sessionId,
  );
  const effectiveComposerTargetSessionId = activeWorkspaceTab.kind === 'chat'
    ? activeWorkspaceTab.sessionId
    : composerTargetSessionId ?? composerChatTabs.at(-1)?.sessionId ?? null;
  const activeWorkRepository = activeWorkTarget?.startsWith('repository:')
    ? workState.repositories.find((repository) => repository.id === activeWorkTarget.slice('repository:'.length)) ?? null
    : null;
  const activeWorkTask = activeWorkTarget?.startsWith('task:')
    ? workState.tasks.find((task) => task.id === activeWorkTarget.slice('task:'.length)) ?? null
    : null;

  useEffect(() => {
    if (activeWorkspaceTab.kind === 'chat') {
      setComposerTargetSessionId(activeWorkspaceTab.sessionId);
      return;
    }
    if (composerTargetSessionId && composerChatTabs.some((tab) => tab.sessionId === composerTargetSessionId)) return;
    setComposerTargetSessionId(composerChatTabs.at(-1)?.sessionId ?? null);
  }, [activeWorkspaceTab.id, activeWorkspaceTab.kind, composerChatTabs.length, composerTargetSessionId]);
  const activeWorkMessages = activeWorkTarget ? workState.messagesByTarget[activeWorkTarget] ?? [] : [];
  const selectedCadenceTask = cadenceState.tasks.find((task) => task.id === cadenceState.selectedTaskId) ?? null;

  // Restore the most recent durable conversation when a thread is revisited.
  // The temporary Untitled tab remains available as a deliberate new chat.
  useEffect(() => {
    if (!activeThread) return;
    let cancelled = false;
    void listConversations(activeThread.id).then((conversations) => {
      if (cancelled || conversations.length === 0) return;
      setWorkspaceTabs((current) => {
        const alreadyOpen = current.tabs.some(
          (tab) => tab.kind === 'chat' && tab.threadId === activeThread.id &&
            conversations.some((conversation) => conversation.id === tab.sessionId),
        );
        return alreadyOpen ? current : openStoredChatTab(current, conversations[0]!);
      });
    }).catch(() => setRepositoryFlowError('Conversation history could not be loaded. Try again.'));
    return () => { cancelled = true; };
  }, [activeThread?.id]);

  // A thread owns its chat tabs. Selecting another rail thread reuses its most
  // recent tab or creates an idle one; it never retargets an existing session's cwd.
  useEffect(() => {
    if (!activeThread || activeWorkspaceTab.kind !== 'chat') return;
    if (activeWorkspaceTab.threadId === null) {
      setWorkspaceTabs((current) => bindChatThread(current, activeWorkspaceTab.id, activeThread.id));
      return;
    }
    if (activeWorkspaceTab.threadId === activeThread.id) return;
    setWorkspaceTabs((current) => {
      const existing = [...current.tabs].reverse().find(
        (tab) => tab.kind === 'chat' && tab.threadId === activeThread.id,
      );
      return existing ? activateTab(current, existing.id) : addChatTab(current, activeThread.id);
    });
  }, [activeThread?.id, activeWorkspaceTab.id, activeWorkspaceTab.kind === 'chat' ? activeWorkspaceTab.threadId : null]);

  useEffect(() => {
    if (activeWorkspaceTab.kind !== 'chat' || !activeWorkspaceTab.sessionId) return;
    let cancelled = false;
    void loadConversation(activeWorkspaceTab.sessionId).then((history) => {
      if (cancelled || !history) return;
      const lastUser = [...history.messages].reverse().find((message) => message.role === 'user');
      const lastAssistant = [...history.messages].reverse().find((message) => message.role === 'assistant');
      setCapTranscript(lastUser?.content ?? '');
      setCapAgent(lastAssistant?.content ?? '');
    }).catch(() => setRepositoryFlowError('This conversation could not be loaded. Try another conversation.'));
    return () => { cancelled = true; };
  }, [activeWorkspaceTab.id]);

  // Switching tabs/threads discards voice before focusing the next chat, but
  // only after the internal runtime has completed its handshake. The selected
  // tab is already the source of truth, so readiness naturally reconciles the
  // latest selection rather than replaying stale boot-window commands.
  useEffect(() => {
    const sessionId = activeWorkspaceTab.kind === 'chat' ? activeWorkspaceTab.sessionId : null;
    if (!maySynchronizeConversation(health.core?.state, Boolean(sessionId), Boolean(activeThread))) return;
    setVoiceMode(false);
    setCapTranscript('');
    setCapAgent('');
    let cancelled = false;
    void (async () => {
      try {
        await releaseCoreVoice();
        if (cancelled || activeWorkspaceTab.kind !== 'chat' || !activeWorkspaceTab.sessionId || !activeThread ||
            (activeWorkspaceTab.threadId !== null && activeWorkspaceTab.threadId !== activeThread.id)) return;
        await openCoreSession(activeWorkspaceTab.sessionId, activeThread.worktreePath, activeWorkspaceTab.title);
        if (cancelled) return;
        await focusCoreSession(activeWorkspaceTab.sessionId);
        if (!cancelled) setConversationSyncFailed(false);
      } catch {
        // A rejection after healthy health can mean the runtime died between
        // renders. Refresh once before choosing global recovery or scoped retry.
        const health = await refresh();
        if (!cancelled && conversationFailureDisposition(health) === 'scoped_retry') {
          setConversationSyncFailed(true);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [activeThread?.id, activeWorkspaceTab.id, conversationRetry, health.core?.state, refresh]);

  /** Add a blank session tab and keep the workspace route visible. */
  const createChat = (): void => {
    setWorkspaceTabs((current) => addChatTab(current, activeThreadId));
    setRoute('live');
  };

  /** Close one tab and release its conversation kernel. */
  const closeWorkspaceTab = (id: string): void => {
    const tab = workspaceTabs.tabs.find((item) => item.id === id);
    if ((tab?.kind === 'edit' || tab?.kind === 'diff') && tab.dirty && !window.confirm(`Discard unsaved changes to ${tab.title}?`)) return;
    if (id === workspaceTabs.activeId) void releaseCoreVoice();
    if (tab?.kind === 'chat' && tab.sessionId) void closeCoreSession(tab.sessionId);
    setWorkspaceTabs((current) => closeTab(current, id));
  };

  /** Open/deduplicate a file tab from the right tree, then hydrate it through
   * the worktree-scoped Rust reader. */
  const openWorkspaceFile = (file: FileNode): void => {
    const existing = workspaceTabs.tabs.find((tab) => tab.kind === 'edit' && tab.path === file.path);
    setWorkspaceTabs((current) => openEditTab(current, file));
    setRoute('live');
    if (existing) return;
    void getFileMetadata(file.path)
      .then(async (metadata) => {
        if (metadata.mode !== 'editable') {
          setWorkspaceTabs((current) => updateEditTab(current, file.path, {
            metadata,
            language: metadata.language,
            readOnly: true,
            dirty: false,
            error: null,
          }));
          return;
        }
        const loaded = await readWorkspaceFile(file.path);
        setWorkspaceTabs((current) => updateEditTab(current, file.path, {
          content: loaded.content,
          savedContent: loaded.content,
          language: loaded.language,
          readOnly: false,
          metadata,
          dirty: false,
          error: null,
        }));
      })
      .catch((error: unknown) => setWorkspaceTabs((current) => updateEditTab(current, file.path, {
        error: error instanceof Error ? error.message : String(error),
      })));
  };

  const openWorkspaceDiff = (change: ChangeEntry, basis: 'head' | 'base' = 'head'): void => {
    if (!activeThread) return;
    const path = `${activeThread.worktreePath}/${change.path}`;
    const name = change.path.split('/').at(-1) ?? change.path;
    setWorkspaceTabs((current) => openDiffTab(current, {
      name, path, relPath: change.path, worktreePath: activeThread.worktreePath,
    }));
    setRoute('live');
    const modified = change.status === 'D'
      ? Promise.resolve({ content: '', language: 'plaintext' })
      : readWorkspaceFile(path);
    const original = basis === 'base' && activeRepository
      ? getGitFileAtBase(activeThread.worktreePath, activeRepository.baseBranch, change.path)
      : getGitFileAtHead(activeThread.worktreePath, change.path);
    void Promise.all([original, modified])
      .then(([original, loaded]) => setWorkspaceTabs((current) => updateDiffTab(current, path, {
        original: original ?? '', content: loaded.content, savedContent: loaded.content,
        language: loaded.language, dirty: false, error: null,
      })))
      .catch((error: unknown) => setWorkspaceTabs((current) => updateDiffTab(current, path, {
        error: error instanceof Error ? error.message : String(error),
      })));
  };

  const openUnsavedWorkspaceChange = (change: UnsavedWorkspaceChange): void => {
    setWorkspaceTabs((current) => {
      const source = current.tabs.find((tab): tab is EditWorkspaceTab | DiffWorkspaceTab =>
        (tab.kind === 'edit' || tab.kind === 'diff') && tab.id === change.tabId,
      );
      if (!source || source.content === null) return activateTab(current, change.tabId);
      const next = openDiffTab(current, {
        name: change.title,
        path: change.absolutePath,
        relPath: change.path,
        worktreePath: activeThread?.worktreePath ?? '',
      });
      return updateDiffTab(next, change.absolutePath, {
        original: source.savedContent ?? '',
        content: source.content,
        savedContent: source.savedContent ?? '',
        language: source.language,
        dirty: true,
        error: null,
        hasErrors: source.hasErrors,
        mode: 'diff',
      });
    });
    setRoute('live');
  };

  /** Route typed text to the visible chat, or the composer-selected chat when a file/terminal is active. */
  const submitWorkspaceText = async (text: string): Promise<void> => {
    let chat = activeWorkspaceTab.kind === 'chat'
      ? activeWorkspaceTab
      : composerChatTabs.find((tab) => tab.sessionId === effectiveComposerTargetSessionId) ?? createUntitledChat(activeThreadId);
    if (activeWorkspaceTab.kind !== 'chat' && !composerChatTabs.some((tab) => tab.id === chat.id)) {
      setWorkspaceTabs((current) => ({
        tabs: [...current.tabs, chat],
        activeId: current.activeId,
      }));
      setComposerTargetSessionId(chat.sessionId);
    }
    if (!chat.sessionId || !activeThread) throw new Error('Select a thread before starting a chat.');
    await openCoreSession(chat.sessionId, activeThread.worktreePath, chat.title);
    await focusCoreSession(chat.sessionId);
    await sendText(chat.sessionId, text);
  };

  // Shared reading-column shell: session pane, static pages, and alerts all
  const workspaceTitle = mode === 'work'
    ? activeWorkRepository?.name ?? (activeWorkTarget?.startsWith('task:') ? workState.tasks.find((task) => activeWorkTarget === workTargetKey('task', task.id))?.title : 'Work') ?? 'Work'
    : activeWorkspaceTab.title;
  const cadenceTitle = cadenceRoute?.kind === 'kanban' ? 'Kanban' : cadenceRoute?.kind === 'artifacts' ? 'Artifacts' : cadenceRoute?.kind === 'new' ? 'New work' : cadenceRoute && 'taskId' in cadenceRoute ? cadenceState.tasks.find((task) => task.id === cadenceRoute.taskId)?.title ?? 'Cadence' : null;
  const windowTitle = isLive ? `${workspaceTitle} - Exec` : isHome ? 'Exec' : `${cadenceTitle ?? pageSpec?.title ?? 'Exec'} - Exec`;
  const showRight = mode === 'code' && rightPanel && isLive;
  const unsavedWorkspaceChanges = getUnsavedWorkspaceChanges(workspaceTabs, activeThread?.worktreePath ?? null);
  return (
    <>
      {/* First chrome row. On macOS the native traffic lights are overlaid on
          the webview and own their own hit area, so the left controls start
          clear of them instead of fighting for the same pixels. */}
      <header
        className={
          'win-nav fixed inset-x-0 top-0 z-[80] flex h-9 items-center border-b border-border bg-sidebar/95 pr-2 backdrop-blur-xl ' +
          (isFullscreen ? 'pl-2' : 'pl-[96px]')
        }
      >
        <div className="flex items-center gap-1">
          <button
            type="button"
            className="flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
            aria-label={sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
            onClick={() => setSidebarOpen((v) => !v)}
          >
            <Icon icon={SidebarToggleGlyph} size="sm" color="inherit" />
          </button>
          <span className="mx-1 h-4 w-px bg-border" />
          <button
            type="button"
            className="flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground disabled:opacity-25 disabled:hover:bg-transparent"
            aria-label="Back"
            disabled={!canBack}
            onClick={goBack}
          >
            <Icon icon={BackGlyph} size="sm" color="inherit" />
          </button>
          <button
            type="button"
            className="flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground disabled:opacity-25 disabled:hover:bg-transparent"
            aria-label="Forward"
            disabled={!canForward}
            onClick={goForward}
          >
            <Icon icon={ForwardGlyph} size="sm" color="inherit" />
          </button>
        </div>

        <div className="pointer-events-none absolute left-1/2 z-10 max-w-[44vw] -translate-x-1/2 truncate text-center text-[12px] font-medium text-muted-foreground">
          {windowTitle}
        </div>

        <div className="ml-auto flex items-center gap-1">
          {isLive && mode === 'code' && (
            <button
              className={`flex h-7 w-7 items-center justify-center rounded-sm transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground ${showRight ? 'bg-muted text-foreground' : 'text-muted-foreground'}`}
              aria-label="Toggle files panel"
              aria-pressed={showRight}
              onClick={() => setRightPanel((v) => !v)}
            >
              <Icon icon={PanelToggleGlyph} size="sm" color="inherit" />
            </button>
          )}
          <button
            className="flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
            aria-label={themeMode === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            title={themeMode === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            onClick={toggleTheme}
          >
            <Icon icon={themeMode === 'dark' ? LightModeGlyph : DarkModeGlyph} size="sm" color="inherit" />
          </button>
          <button
            className={`flex h-7 w-7 items-center justify-center rounded-sm transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground ${route === 'settings' ? 'bg-muted text-foreground' : 'text-muted-foreground'}`}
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
        onModeChange={handleModeChange}
        workspace={workspace}
        activeThreadId={activeThreadId}
        activePage={isLive ? '' : route}
        width={sidebarWidth}
        onResizeWidth={setSidebarWidth}
        onNavigate={navigate}
        onRepositoryAction={handleRepositoryAction}
        onCreateThread={(repositoryId) => void createThread(repositoryId)}
        onRemoveThread={(threadId) => void removeThread(threadId)}
        onDeleteRepository={(repositoryId) => void handleDeleteRepository(repositoryId)}
        workState={workState}
        activeWorkTarget={activeWorkTarget}
        onWorkCreateRepository={() => setWorkCreateRepositoryOpen(true)}
        onWorkOpenTarget={openWorkTarget}
        onWorkNewTask={() => createWorkTask()}
        cadenceTasks={cadenceState.tasks}
      />

      {repositoryFlowError && (
        <div className="fixed left-1/2 top-12 z-[90] w-[min(520px,calc(100vw-32px))] -translate-x-1/2 shadow-floating">
          <Banner
            status="error"
            title="Couldn’t complete that action"
            description={repositoryFlowError}
            container="card"
            isDismissable
            onDismiss={() => setRepositoryFlowError(null)}
          />
        </div>
      )}
      {repositoryFlowBusy && <span className="sr-only" role="status">Adding repository…</span>}
      {repositoryOperation && repositoryAction === null && (
        <ProgressModal
          open
          operation={repositoryOperation}
          onCancel={() => void cancelOperation(repositoryOperation.id)}
          cancelling={repositoryOperation.state === 'cancelling'}
        />
      )}
      <OpenGitHubModal
        open={repositoryAction === 'github'}
        defaultLocation={repositoryDefaultsRoot}
        onClose={() => setRepositoryAction(null)}
        onBrowse={() => pickFolder('Choose clone location')}
        onStartClone={startClone}
        onCompleted={openRepositoryWithThread}
        completionOperation={repositoryOperation}
        onCancelCompletion={cancelCurrentRepositoryOperation}
        onConnectGitHub={() => setRepositoryFlowError('GitHub connection is coming in a follow-up. Clone a public URL for now.')}
      />
      <QuickStartModal
        open={repositoryAction === 'quick-start'}
        defaultParent={repositoryDefaultsRoot}
        onClose={() => setRepositoryAction(null)}
        onBrowse={() => pickFolder('Choose parent folder')}
        onStartCreate={startScaffold}
        onCompleted={openRepositoryWithThread}
        completionOperation={repositoryOperation}
        onCancelCompletion={cancelCurrentRepositoryOperation}
      />
      <WorkCreateRepositoryModal
        open={workCreateRepositoryOpen}
        onClose={() => setWorkCreateRepositoryOpen(false)}
        onCreate={createWorkRepository}
      />

      {/* Column 2 — the editor: breadcrumb · tabs · artifacts · composer. */}
      <main id="content" className="relative flex min-h-0 flex-col bg-background">
        {health.audio?.state === 'unavailable' && health.core?.state === 'healthy' && (
          <Banner
            status="warning"
            title={health.audio.message}
            description="You can continue using text while voice is unavailable."
            container="section"
            endContent={<Button label="Try again" size="sm" variant="secondary" clickAction={restartCore} />}
          />
        )}
        {isLive && mode === 'code' && (
          <>
            <WorkspaceTabs
              tabs={workspaceTabs.tabs}
              activeId={workspaceTabs.activeId}
              onActivate={(id) => {
                const tab = workspaceTabs.tabs.find((item) => item.id === id);
                if (tab?.kind === 'chat' && tab.threadId) setActiveThreadId(tab.threadId);
                setWorkspaceTabs((current) => activateTab(current, id));
              }}
              onClose={closeWorkspaceTab}
              onNewChat={createChat}
            />
            {selectedCadenceTask?.status === 'in_progress' && selectedCadenceTask.repositoryId === activeRepository?.id && (
              <CadencePhaseStrip task={selectedCadenceTask} onOpenPlan={() => navigate(`cadence-plan:${selectedCadenceTask.id}`)} />
            )}
          </>
        )}
        {/* Home and workspace canvases occupy the same editor column. */}
        <section className="min-h-0 flex-1 overflow-y-auto" hidden={!isHome}>
          {mode === 'work' ? (
            <WorkHomePage
              repositories={workState.repositories}
              onOpenProfile={() => navigate('profile')}
              onCreateRepository={() => setWorkCreateRepositoryOpen(true)}
              onSubmitPrompt={(text, repositoryId) => submitWorkPrompt(text, repositoryId ? workTargetKey('repository', repositoryId) : null)}
            />
          ) : (
            <HomePage
              workspace={workspace}
              onOpenRepository={() => void openLocalRepository()}
              onOpenGitHub={() => setRepositoryAction('github')}
              onStartFromScratch={() => setRepositoryAction('quick-start')}
              onOpenProfile={() => navigate('profile')}
              onOpenRecentRepository={(id) => {
                const repository = workspace.repositories.find((item) => item.id === id);
                if (repository) void openRepositoryWithThread(repository);
              }}
            />
          )}
        </section>
        <section className="min-h-0 flex-1 overflow-hidden" hidden={!isLive}>
          {mode === 'work' ? (
            <WorkRepositoryPage
              repository={activeWorkRepository}
              taskTitle={activeWorkTask?.title ?? null}
              messages={activeWorkMessages}
              onSubmitPrompt={(text) => submitWorkPrompt(text)}
            />
          ) : activeWorkspaceTab.kind === 'chat' ? (
            <div className="mx-auto h-full w-full max-w-[900px] px-8 pt-3">
              {conversationSyncFailed && !coreUnavailable && (
                <Banner
                  status="error"
                  title="Couldn’t open this conversation"
                  description="Try opening it again."
                  container="card"
                  endContent={<Button label="Try again" size="sm" variant="secondary" clickAction={() => setConversationRetry((attempt) => attempt + 1)} />}
                />
              )}
              <TurnLog sessionId={activeWorkspaceTab.sessionId} state={sessState} />
            </div>
          ) : activeWorkspaceTab.kind === 'edit' && activeWorkspaceTab.metadata?.mode === 'large-readonly' ? (
            <LargeFileView metadata={activeWorkspaceTab.metadata} />
          ) : activeWorkspaceTab.kind === 'edit' && activeWorkspaceTab.metadata && ['metadata-only', 'binary'].includes(activeWorkspaceTab.metadata.mode) ? (
            <UnsupportedFileView metadata={activeWorkspaceTab.metadata} />
          ) : activeWorkspaceTab.kind === 'edit' ? (
            <CodeEditor
              tab={activeWorkspaceTab}
              worktreePath={activeThread?.worktreePath ?? null}
              bottomInset={composerClearance.height + composerClearance.gap}
              onDiagnosticsChange={(hasErrors) => setWorkspaceTabs((current) => updateEditTab(current, activeWorkspaceTab.path, { hasErrors }))}
              onChange={(content) => setWorkspaceTabs((current) => updateEditTab(current, activeWorkspaceTab.path, {
                content,
                dirty: content !== activeWorkspaceTab.savedContent,
              }))}
              onSave={async () => {
                if (activeWorkspaceTab.content === null) return;
                const metadata = await writeWorkspaceFile(
                  activeWorkspaceTab.path,
                  activeWorkspaceTab.content,
                  activeWorkspaceTab.metadata?.modifiedAt,
                );
                setWorkspaceTabs((current) => updateEditTab(current, activeWorkspaceTab.path, {
                  dirty: false,
                  savedContent: activeWorkspaceTab.content,
                  metadata,
                }));
                setChangesVersion((version) => version + 1);
              }}
            />
          ) : activeWorkspaceTab.kind === 'terminal' ? (
            <TerminalView
              sessionId={activeWorkspaceTab.terminalId}
              title={activeWorkspaceTab.title}
              threadId={activeWorkspaceTab.threadId}
              cwd={activeWorkspaceTab.cwd}
              bottomInset={composerClearance.height}
              onMinimize={() => closeWorkspaceTab(activeWorkspaceTab.id)}
            />
          ) : (
            <DiffView
              tab={activeWorkspaceTab}
              onModeChange={(mode) => setWorkspaceTabs((current) => updateDiffTab(current, activeWorkspaceTab.path, { mode }))}
              onChange={(content) => setWorkspaceTabs((current) => updateDiffTab(current, activeWorkspaceTab.path, {
                content,
                dirty: content !== activeWorkspaceTab.savedContent,
              }))}
              onSave={async () => {
                if (activeWorkspaceTab.content === null || activeWorkspaceTab.mode !== 'edit') return;
                await writeWorkspaceFile(activeWorkspaceTab.path, activeWorkspaceTab.content);
                setWorkspaceTabs((current) => updateDiffTab(current, activeWorkspaceTab.path, {
                  dirty: false,
                  savedContent: activeWorkspaceTab.content,
                }));
                setChangesVersion((version) => version + 1);
              }}
            />
          )}
        </section>
        <section className="min-h-0 flex-1 overflow-hidden" hidden={!cadenceRoute || mode !== 'code'}>
          {cadenceRoute && mode === 'code' && (
            <CadenceSurface
              route={cadenceRoute}
              repositories={workspace.repositories}
              onNavigate={navigate}
              onStartImplementation={(repositoryId) => {
                const thread = workspace.threads.find((item) => item.repositoryId === repositoryId);
                if (thread) navigate(`thread:${thread.id}`);
              }}
              onCreateRepository={() => setRepositoryAction('quick-start')}
            />
          )}
        </section>
        <section className="min-h-0 flex-1 overflow-y-auto px-8 py-6" hidden={isHome || isLive || !!cadenceRoute}>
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

        {coreUnavailable && (
          <div className="absolute inset-0 z-40 flex items-center justify-center bg-background/90 px-6" role="alert">
            <ExecRecovery onRestart={restartExec} onQuit={quitExec} />
          </div>
        )}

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
            side panel opens, closes, or resizes while the Exec Console has focus. */}
        {isLive && mode === 'code' && (
          <div
            ref={composerDockRef}
            className={
              'pointer-events-none absolute inset-x-0 bottom-0 z-20 flex min-w-0 flex-col items-center px-4 sm:px-6 ' +
              (voiceMode ? 'pb-5' : '')
            }
          >
            <div
              className={
                'pointer-events-auto flex w-full min-w-0 flex-col items-center transition-[transform,opacity] duration-(--duration-dock) ease-emphasized ' +
                'max-w-[900px] ' +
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
                    onSwitchToText={() => {
                      setVoiceMode(false);
                      setCapTranscript('');
                      setCapAgent('');
                      void releaseCoreVoice().catch(() => setRepositoryFlowError('Voice could not be released. Try again.'),
                      );
                    }}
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
                  targetOptions={composerChatTabs.map((tab) => ({ id: tab.sessionId!, title: tab.title }))}
                  selectedTargetId={effectiveComposerTargetSessionId}
                  onTargetChange={setComposerTargetSessionId}
                />
              )}
            </div>
          </div>
        )}
      </main>

      {/* Column 3 — files + terminal. Kept mounted while live so the grid
          column can animate open/closed (width driven by --col-right); the
          overflow-hidden column clips its content during the transition. */}
      {isLive && mode === 'code' && (
        <RightPanel
          rootPath={activeThread?.worktreePath ?? null}
          repository={activeRepository}
          thread={activeThread}
          changesVersion={changesVersion}
          unsavedChanges={unsavedWorkspaceChanges}
          activeFilePath={activeFilePath}
          expandedTerminalIds={new Set(workspaceTabs.tabs
            .filter((tab) => tab.kind === 'terminal')
            .map((tab) => tab.terminalId))}
          onExpandTerminal={(terminalId, title, threadId, cwd) =>
            setWorkspaceTabs((current) => openTerminalTab(current, { terminalId, title, threadId, cwd }))
          }
          onOpenFile={openWorkspaceFile}
          onOpenChange={(change) => openWorkspaceDiff(change, 'head')}
          onOpenReview={(change) => openWorkspaceDiff(change, 'base')}
          onOpenUnsavedChange={openUnsavedWorkspaceChange}
          onResizeWidth={setRightWidth}
        />
      )}
    </>
  );
}

// --- mount -------------------------------------------------------------------------

// Fail loudly at boot if the skeleton is broken - a silently half-mounted console
// would still ack console:ready and strand the user on a blank window.
const el = document.getElementById('root');
if (!el) throw new Error('console: #root missing');

/** Keep authentication in the currently visible Exec Console. A manual logout swaps
 * the entire workspace for the returning-user screen; it never leaves stale
 * account UI mounted underneath a second native window. */
function HubRoot(): React.JSX.Element {
  const auth = useAuthView();
  const signedIn = auth.phase === 'signed_in';

  if (signedIn) {
    // Seed cadence fixtures in any dev build (browser harness OR Tauri dev) so
    // the frontend-only Kanban/Artifacts surfaces are visible while iterating.
    // Production builds have import.meta.env.DEV === false, so they stay
    // honestly empty until real cadence data exists.
    return (
      <CadenceProvider fixtureRepositoryIds={import.meta.env.DEV ? ['p-exec', 'p-tune'] : null}>
        <ExecConsoleApp />
      </CadenceProvider>
    );
  }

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

// UI-only dev (`npm run dev`/`design`): no Tauri runtime, so seed the console with a
// mock session and mount a toolbar that drives it — otherwise the admin panel
// renders empty in the browser. Same guard as the overlay; dynamic import +
// `import.meta.env.DEV` keep the harness out of the shipped bundle, and
// __TAURI_INTERNALS__ keeps it off under `make dev`/Tauri.
if (import.meta.env.DEV && !('__TAURI_INTERNALS__' in window)) {
  void import('./console-dev-harness.js').then((m) => m.installConsoleDevControls());
}

createRoot(el).render(
  <StrictMode>
    <ThemeProvider>
      <HubRoot />
    </ThemeProvider>
  </StrictMode>,
);
