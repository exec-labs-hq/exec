/**
 * Exec Console window root - mounts <ExecConsoleApp/> (sidebar + content pane) under React
 * StrictMode, routes between pages, and mirrors the core's event stream into
 * props for the components (report §5.3).
 * Why: the console is the coding workspace.  Harness Host owns every coding
 * turn, approval, activity record, and restored conversation, while Voice Input
 * Host only contributes finalized user transcripts.
 * How it fits: native events -> shared react hooks -> ExecConsoleApp state ->
 * components; user intents -> typed IPC -> Harness Host.
 * Perf: high-frequency audio levels are subscribed inside WaveformView, so this root only re-renders on the
 * low-frequency events (state:changed, perms:changed, console:navigate).
 */
// Tailwind utilities + @theme tokens; console.css (residual chrome + keyframes +
// the shared-gate button skin) still loads via index.html <link>.
import '../styles/index.css';
import { Show, useClerk } from '@clerk/react';
import { StrictMode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  cancel,
  cancelOperation,
  startClone,
  bindVoiceConversation,
  emitConsoleReady,
  getFileMetadata,
  getGitFileAtBase,
  getRepositoryDefaults,
  getGitFileAtHead,
  getHarnessModels,
  getWorkProject,
  getState,
  startCreateThreadWorktree,
  startArchiveThreadWorktree,
  isWindowFullscreen,
  loadWorkWorkspace,
  loadWorkspace,
  openHarnessConversation,
  importWorkContextFile,
  restoreHarnessConversation,
  onHarnessStorageHealth,
  onWindowResized,
  pickFolder,
  pickWorkContextFile,
  readWorkspaceFile,
  restartExec,
  releaseVoiceInput,
  removeWorkContextItem,
  unbindVoiceConversation,
  quitExec,
  startRegisterRepository,
  deleteRepository,
  startScaffold,
  createHarnessSession,
  createWorkProject as createPersistedWorkProject,
  invokeHarnessCommand,
  interruptHarnessSession,
  resumeHarnessSession,
  sendHarnessText,
  saveWorkProjectInstructions,
  setVoiceMuted,
  retryVoice,
  writeWorkspaceFile,
  waitForOperation,
  wake,
} from '../shared/ipc.js';
import type {
  ConversationListItem,
  HarnessConversationSnapshot,
  WorkProjectDetail,
} from '../shared/ipc.js';
import type { ErrorPayload, SessionState } from '../shared/events.js';
import { errorMessage, type OperationSnapshot } from '../shared/operations.js';
import { conversationFailureDisposition, maySynchronizeConversation } from '../shared/conversation-recovery.js';
import { afterNextPaint, useCoreEvent, useEmitOnceAfterPaint, usePerms, useServiceHealth } from '../shared/react/index.js';
import { ThemeProvider, useThemeMode } from '../shared/AppTheme.js';
import { execClerkAppearance } from '../shared/clerk-appearance.js';
import { Icon } from '@astryxdesign/core/Icon';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Sidebar } from './Sidebar';
import { WorkspaceTabs } from './WorkspaceTabs.js';
import { CodeEditor } from './editor/CodeEditor.js';
import { DiffView } from './editor/DiffView.js';
import { originalPathForChange } from './diff-contracts.js';
import { LargeFileView } from './editor/LargeFileView.js';
import { OutputView } from './editor/OutputView.js';
import { UnsupportedFileView } from './editor/UnsupportedFileView.js';
import { TerminalView } from './editor/TerminalView.js';
import { HomePage } from './HomePage';
import { WorkHomePage } from './WorkHomePage.js';
import { WorkRepositoryPage } from './WorkRepositoryPage.js';
import { CadenceProvider, useCadence } from './cadence/CadenceProvider.js';
import { CadenceSurface } from './cadence/CadenceSurface.js';
import { CadencePhaseStrip } from './cadence/CadencePhaseStrip.js';
import { parseCadenceRoute } from './cadence/cadence-model.js';
import { HarnessThreadView } from './HarnessThreadView.js';
import { HarnessComposer } from './HarnessComposer.js';
import { RightPanel } from './RightPanel';
import type { RepositoryAction } from './modals/RepositoryMenu.js';
import { OpenGitHubModal } from './modals/OpenGitHubModal.js';
import { QuickStartModal } from './modals/QuickStartModal.js';
import { ProgressModal } from './modals/ProgressModal.js';
import { ExecRecovery } from './ExecRecovery.js';
import { WorkCreateRepositoryModal } from './modals/WorkCreateRepositoryModal.js';
import { MemoryPage, PAGES, PlaceholderPage } from './Pages';
import { SettingsPage, routeForSettingsTab, settingsTabForRoute } from './SettingsPage.js';
import type { WorkspaceMode } from './WorkspaceSwitcher';
import {
  getInitialWorkspace,
  type ChangeEntry,
  type FileNode,
  type Repository,
} from './workspace-model';
import {
  emptyWorkState,
  mergeWorkStatePage,
  workStateFromPage,
  workTargetKey,
} from './work-model.js';
import {
  activateTab,
  addChatTab,
  addHarnessDraftChat,
  bindHarnessChat,
  bindChatThread,
  chatTabDismissal,
  closeTab,
  createUntitledChat,
  initialWorkspaceTabs,
  initialThreadWorkspaceTabs,
  openStoredChatTab,
  openDiffTab,
  openEditTab,
  openOutputTab,
  openTerminalTab,
  getUnsavedWorkspaceChanges,
  updateDiffTab,
  updateEditTab,
  type DiffWorkspaceTab,
  type EditWorkspaceTab,
  type UnsavedWorkspaceChange,
} from './workspace-tabs.js';
import { VoiceCluster } from '../shared/cluster/VoiceCluster.js';
import { ClerkSessionBridge } from '../shared/ClerkSessionBridge.js';
import { OrganizationProvider } from '../shared/OrganizationProvider.js';
import { OrganizationGate } from '../organization/OrganizationGate.js';
import { installClerkDesktopBridge } from '../shared/clerk-desktop-bridge.js';
import { installClerkFapiTransport } from '../shared/clerk-fapi-transport.js';
import { TauriClerkProvider } from '../shared/TauriClerkProvider.js';
import {
  BackGlyph,
  DarkModeGlyph,
  EndGlyph,
  ForwardGlyph,
  LightModeGlyph,
  PanelToggleGlyph,
  SettingsGlyph,
  SidebarToggleGlyph,
} from '../shared/icons';

// --- live-state vocabulary -----------------------------------------------------

/** States that mean voice capture is active. */
const LIVE_STATES: ReadonlySet<SessionState> = new Set([
  'listening',
  'ptt_capture',
  'handsfree_locked',
  'thinking',
  'speaking',
  'acting',
]);

// --- app component ---------------------------------------------------------------

/** The whole console: mirrored core snapshot in, rendered panes out. All state
 * here is a render input — the core owns every transition. */
function ExecConsoleApp(): React.JSX.Element {
  const { openUserProfile } = useClerk();
  /** Light/dark appearance, owned by ThemeProvider and toggled from the top bar. */
  const { mode: themeMode, toggle: toggleTheme } = useThemeMode();
  /** Which pane the user is looking at ('home', 'live', or a PAGES key). */
  const [route, setRoute] = useState('home');
  const isHome = route === 'home';
  const isLive = route === 'live';
  const isSettingsRoute = route === 'settings'
    || route === 'skills'
    || route === 'voice'
    || route === 'perms'
    || route.startsWith('settings:');
  /** Top-level workspace mode (Work planning vs Code execution). Default Code —
   * the app opens straight into the execution/artifact surface. */
  const [mode, setMode] = useState<WorkspaceMode>('code');
  const [workState, setWorkState] = useState(emptyWorkState);
  const [activeWorkTarget, setActiveWorkTarget] = useState<string | null>(null);
  const activeWorkTargetRef = useRef<string | null>(null);
  activeWorkTargetRef.current = activeWorkTarget;
  const [workDraftScopeId, setWorkDraftScopeId] = useState<string | null>(null);
  const [selectedWorkProjectId, setSelectedWorkProjectId] = useState<string | null>(null);
  const [workWorkspaceError, setWorkWorkspaceError] = useState<string | null>(null);
  const [workProjectDetails, setWorkProjectDetails] = useState<Record<string, WorkProjectDetail>>({});
  const [workComposerHarnessId, setWorkComposerHarnessId] = useState<string | null>(null);
  const workRefreshGeneration = useRef(0);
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
  const [restoredConversationSnapshots, setRestoredConversationSnapshots] = useState<Record<string, HarnessConversationSnapshot>>({});
  const [harnessConversationStates, setHarnessConversationStates] = useState<Record<string, string>>({});
  const [conversationResumeStates, setConversationResumeStates] = useState<Record<string, 'resuming' | 'failed'>>({});
  /** Bumped when durable conversation metadata may have moved, so the saved
   * conversation list refreshes from page one and merges by id. */
  const [conversationsVersion, setConversationsVersion] = useState(0);
  const [storageHealth, setStorageHealth] = useState<'healthy' | 'degraded' | 'stalled'>('healthy');
  const workspaceTabsByThreadRef = useRef<Record<string, ReturnType<typeof initialWorkspaceTabs>>>({});
  const harnessReadyByConversation = useRef<Record<string, Awaited<ReturnType<typeof createHarnessSession>>>>({});
  const workPendingReadyRef = useRef<Awaited<ReturnType<typeof createHarnessSession>> | null>(null);
  const resumedConversationIds = useRef(new Set<string>());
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
  /** The worktree a late async result must still belong to before it reports. */
  const activeThreadIdRef = useRef<string | null>(null);
  activeThreadIdRef.current = activeThreadId;
  /** Latest FSM state (live-card accent). */
  const [sessState, setSessState] = useState<SessionState>('idle');
  const [liveSessionId, setLiveSessionId] = useState<string | null>(null);
  // Tracks the live session id across events so the handler can detect a NEW
  // session without depending on render timing.
  const liveIdRef = useRef<string | null>(null);
  /** Permission snapshot held at window scope (not inside the perms page):
   * events that arrive while another page shows must not be lost. */
  const perms = usePerms();
  const { health, refresh, restartCore } = useServiceHealth();
  const voiceInputEnabled = health.audio !== undefined;
  const coreUnavailable = health.core?.state === 'unavailable';
  const [conversationSyncFailed, setConversationSyncFailed] = useState(false);
  const [conversationRetry, setConversationRetry] = useState(0);
  /** Error payload store; the banner shows while the FSM sits in 'error'. */
  const [err, setErr] = useState<ErrorPayload | null>(null);
  const voiceUnavailable = err?.message === "Voice isn't available right now. You can keep using text.";
  /** Mirrored engine-boundary microphone privacy state. */
  const [muted, setMuted] = useState(false);
  /** Input mode for the live workspace: voice panel (default) or text composer. */
  const [voiceMode, setVoiceMode] = useState(false);
  /* The composer is part of the workspace, not a focus-follows affordance: it
   * stays put whether or not Exec owns focus, so a task you were mid-way through
   * typing is still there when you come back from a browser. `dock:changed` still
   * drives the floating pill in the overlay window; the console no longer listens. */
  const composerDockRef = useRef<HTMLDivElement>(null);
  const [composerClearance, setComposerClearance] = useState({ height: 0, gap: 0 });

  useLayoutEffect(() => {
    const dock = composerDockRef.current;
    if (!dock || !isLive || mode !== 'code') {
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
  }, [isLive, mode, voiceMode]);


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

  useCoreEvent('error', setErr);
  useCoreEvent('voice:muted', ({ muted: next }) => setMuted(next));

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void onHarnessStorageHealth(setStorageHealth).then((stop) => { unlisten = stop; });
    return () => unlisten?.();
  }, []);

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

  const refreshWorkWorkspace = useCallback(async (): Promise<void> => {
    const generation = ++workRefreshGeneration.current;
    try {
      const page = await loadWorkWorkspace();
      if (generation !== workRefreshGeneration.current) return;
      setWorkState(workStateFromPage(page));
      setWorkDraftScopeId((current) => current ?? page.inboxScopeId);
      setSelectedWorkProjectId((current) => current && page.projects.some((project) => project.id === current)
        ? current
        : null);
      setWorkWorkspaceError(null);
    } catch (error) {
      if (generation === workRefreshGeneration.current) setWorkWorkspaceError(errorMessage(error));
    }
  }, []);

  const loadMoreWorkProjects = async (): Promise<void> => {
    if (!workState.nextCursor) return;
    const generation = ++workRefreshGeneration.current;
    try {
      const page = await loadWorkWorkspace(workState.nextCursor);
      if (generation !== workRefreshGeneration.current) return;
      setWorkState((current) => mergeWorkStatePage(current, page));
    } catch (error) {
      if (generation === workRefreshGeneration.current) setWorkWorkspaceError(errorMessage(error));
    }
  };

  useEffect(() => {
    if (mode === 'work') void refreshWorkWorkspace();
  }, [mode, refreshWorkWorkspace]);

  useEffect(() => {
    if (!activeThreadId) return;
    setWorkspace((current) => ({
      ...current,
      threads: current.threads.map((thread) =>
        thread.id === activeThreadId && thread.activity ? { ...thread, activity: false } : thread,
      ),
    }));
  }, [activeThreadId]);

  // Pull once on mount: a fast Voice Input Host boot failure broadcasts its error before
  // any window's listeners exist and tauri never replays it. Seed only if no
  // live event has moved us off idle yet, so a real transition always wins.
  useEffect(() => {
    void getState().then(({ state, error, muted: nextMuted }) => {
      if (state) setSessState((cur) => (cur === 'idle' ? state.state : cur));
      if (error) setErr((cur) => cur ?? error);
      setMuted(nextMuted);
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
      if (target === 'profile') {
        // One appearance for every Clerk surface, read from the live tokens so
        // the modal matches the current theme instead of Clerk's defaults.
        openUserProfile(execClerkAppearance());
        return;
      }
      if (target === 'work') {
        setMode('work');
        historiesRef.current.work = { stack: [{ route: 'home', threadId: null }], index: 0 };
        applyView({ route: 'home', threadId: null });
        setHistVer((n) => n + 1);
        return;
      }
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
    [applyView, historyFor, mode, openThreadWorkspace, openUserProfile],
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

  /**
   * Leave the settings page.
   *
   * Settings is pushed onto history when it opens, and switching sections does
   * not push, so one step back always lands on the surface the user came from.
   * A settings deep link at startup has nothing behind it, so that case goes
   * home rather than leaving the page with no exit.
   */
  const closeSettings = useCallback(() => {
    if (canBack) {
      goBack();
      return;
    }
    navigate('home');
  }, [canBack, goBack, navigate]);

  // Core-driven deep links: `open_exec_console` callers pass a route (pill "Fix it" ->
  // 'perms' and other native navigation requests. The shell relays it here -
  // the invoke itself can't reach this webview.
  useCoreEvent('console:navigate', (p) => navigate(p.page));

  useCoreEvent('state:changed', (p) => {
    const live = p.session_id !== null && LIVE_STATES.has(p.state);
    setSessState(p.state);
    if (live) setRoute((currentRoute) => (currentRoute === 'home' ? 'live' : currentRoute));
    // Voice errors clear once capture returns to idle.
    if (p.state === 'idle') setErr(null);
    if (live && p.session_id !== liveIdRef.current) {
      liveIdRef.current = p.session_id;
      setLiveSessionId(p.session_id);
    } else if (!live && liveIdRef.current !== null && (p.state === 'idle' || p.state === 'error')) {
      liveIdRef.current = null;
      setLiveSessionId(null);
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
      const sessionIds = new Set(threadTabs.flatMap((tab) => tab.kind === 'chat' && tab.sessionId ? [tab.sessionId] : []));
      for (const conversationId of sessionIds) void unbindVoiceConversation(conversationId);
      if (activeThreadId === threadId) void releaseVoiceInput();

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
      const repositorySessionIds = new Set(repositoryTabs.flatMap((tab) => tab.kind === 'chat' && tab.sessionId ? [tab.sessionId] : []));
      for (const conversationId of repositorySessionIds) void unbindVoiceConversation(conversationId);
      void releaseVoiceInput();
      for (const threadId of removedThreadIds) delete workspaceTabsByThreadRef.current[threadId];

      setWorkspace((current) => ({
        ...current,
        repositories: current.repositories.filter((item) => item.id !== repositoryId),
        threads: current.threads.filter((item) => item.repositoryId !== repositoryId),
      }));
      setActiveThreadId(null);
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
    activeWorkTargetRef.current = target;
    setActiveWorkTarget(target);
    setRoute('live');
    if (!target.startsWith('task:')) {
      setWorkComposerHarnessId(null);
      return;
    }
    const conversationId = target.slice('task:'.length);
    void openHarnessConversation(conversationId).then((snapshot) => {
      setRestoredConversationSnapshots((current) => ({
        ...current,
        [snapshot.binding.id]: snapshot,
      }));
      if (activeWorkTargetRef.current === target) attemptNativeResume(snapshot.binding.id);
    }).catch((error) => {
      if (activeWorkTargetRef.current === target) setWorkWorkspaceError(errorMessage(error));
    });
  };

  const createWorkRepository = async (input: { name: string; category: string }): Promise<void> => {
    try {
      const project = await createPersistedWorkProject(input.name, input.category);
      await refreshWorkWorkspace();
      setWorkCreateRepositoryOpen(false);
      openWorkTarget(workTargetKey('repository', project.id));
    } catch (error) {
      setWorkWorkspaceError(errorMessage(error));
    }
  };

  const createWorkTask = (projectId: string | null = null): void => {
    setWorkDraftScopeId(projectId ?? workState.inboxScopeId);
    activeWorkTargetRef.current = null;
    setActiveWorkTarget(null);
    setWorkComposerHarnessId(null);
    setMode('work');
    setRoute('live');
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
  const activeWorkRepository = activeWorkTarget?.startsWith('repository:')
    ? workState.repositories.find((repository) => repository.id === activeWorkTarget.slice('repository:'.length)) ?? null
    : null;
  const activeWorkTask = activeWorkTarget?.startsWith('task:')
    ? workState.tasks.find((task) => task.id === activeWorkTarget.slice('task:'.length)) ?? null
    : null;
  const activeWorkConversationId = activeWorkTask?.id ?? null;
  const activeWorkSnapshot = activeWorkConversationId
    ? restoredConversationSnapshots[activeWorkConversationId]
    : undefined;
  const activeWorkReady = activeWorkConversationId
    ? harnessReadyByConversation.current[activeWorkConversationId]
    : undefined;
  const activeWorkScopeId = activeWorkTask?.scopeId
    ?? activeWorkRepository?.id
    ?? workDraftScopeId
    ?? workState.inboxScopeId;
  const selectedCadenceTask = cadenceState.tasks.find((task) => task.id === cadenceState.selectedTaskId) ?? null;

  useEffect(() => {
    if (!activeWorkRepository) return;
    let cancelled = false;
    void getWorkProject(activeWorkRepository.id).then((detail) => {
      if (!cancelled) updateWorkProjectDetail(detail);
    }).catch((error) => {
      if (!cancelled) setWorkWorkspaceError(errorMessage(error));
    });
    return () => { cancelled = true; };
  }, [activeWorkRepository?.id]);

  const updateWorkProjectDetail = (detail: WorkProjectDetail): void => {
    setWorkProjectDetails((current) => {
      const existing = current[detail.id];
      return existing && existing.contextRevision > detail.contextRevision
        ? current
        : { ...current, [detail.id]: detail };
    });
  };

  const saveActiveWorkInstructions = async (instructions: string): Promise<void> => {
    if (!activeWorkRepository) return;
    const detail = workProjectDetails[activeWorkRepository.id];
    if (!detail) throw new Error('The project is still loading.');
    try {
      updateWorkProjectDetail(await saveWorkProjectInstructions(
        detail.id,
        instructions,
        detail.contextRevision,
      ));
    } catch (error) {
      setWorkWorkspaceError(errorMessage(error));
      void getWorkProject(activeWorkRepository.id).then(updateWorkProjectDetail).catch(() => undefined);
      throw error;
    }
  };

  const addActiveWorkContext = async (): Promise<void> => {
    if (!activeWorkRepository) return;
    try {
      const token = await pickWorkContextFile(activeWorkRepository.id);
      if (!token) return;
      updateWorkProjectDetail(await importWorkContextFile(activeWorkRepository.id, token));
      await refreshWorkWorkspace();
    } catch (error) {
      setWorkWorkspaceError(errorMessage(error));
    }
  };

  const removeActiveWorkContext = async (contextId: string): Promise<void> => {
    if (!activeWorkRepository) return;
    try {
      updateWorkProjectDetail(await removeWorkContextItem(activeWorkRepository.id, contextId));
      await refreshWorkWorkspace();
    } catch (error) {
      setWorkWorkspaceError(errorMessage(error));
    }
  };

  // Durable conversation metadata moved whenever a conversation changed
  // lifecycle state: its activity, and often its derived title, are new. The
  // list refreshes from page one and merges by id rather than re-sorting
  // renderer copies of rows it may not have loaded.
  useEffect(() => {
    setConversationsVersion((version) => version + 1);
  }, [harnessConversationStates]);

  /** Reconnect one saved conversation to its coding agent, at most once per
   * renderer lifetime, and never before its durable history is on screen.
   *
   * The paint fence is the ordering contract. Resume marks the conversation
   * `resuming`, which is itself visible state, so starting it earlier could
   * put reconnect UI in front of history a person has not seen yet. A single
   * animation frame runs before the browser paints, so this waits for the
   * frame after the one that committed the snapshot. A resume failure then
   * stays scoped to a conversation whose saved history is already readable. */
  const attemptNativeResume = (conversationId: string): void => {
    if (resumedConversationIds.current.has(conversationId)) return;
    resumedConversationIds.current.add(conversationId);
    afterNextPaint(() => startNativeResume(conversationId));
  };

  const startNativeResume = (conversationId: string): void => {
    setConversationResumeStates((current) => ({ ...current, [conversationId]: 'resuming' }));
    void resumeHarnessSession(conversationId).then((ready) => {
      harnessReadyByConversation.current[conversationId] = ready;
      setConversationResumeStates((current) => {
        const next = { ...current };
        delete next[conversationId];
        return next;
      });
    }).catch(() => {
      setConversationResumeStates((current) => ({ ...current, [conversationId]: 'failed' }));
    });
  };

  // Restore the durable pointer, not a timestamp-sorted approximation. The
  // local snapshot paints before a best-effort native resume, so a slow or
  // failed process never hides durable history. Saved conversations stay in the
  // Conversations list until the person opens one: entering a worktree must not
  // mount a tab per conversation. The temporary Untitled tab remains available
  // as a deliberate new chat.
  useEffect(() => {
    if (!activeThread) return;
    let cancelled = false;
    void restoreHarnessConversation(activeThread.id).then((snapshot) => {
      if (cancelled || !snapshot) return;
      const conversation = snapshot.binding;
      setRestoredConversationSnapshots((current) => ({ ...current, [conversation.id]: snapshot }));
      setWorkspaceTabs((current) => openStoredChatTab(current, conversation));
      attemptNativeResume(conversation.id);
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

  // Voice has no coding path of its own. Switching chats binds the input
  // runtime to the active conversation only after that conversation already
  // exists, so a final transcript can be delivered to its selected harness.
  // The selected tab remains the source of truth across boot/recovery.
  useEffect(() => {
    if (!voiceInputEnabled) return;
    const sessionId = activeWorkspaceTab.kind === 'chat' ? activeWorkspaceTab.sessionId : null;
    if (activeWorkspaceTab.kind !== 'chat') return;
    if (!maySynchronizeConversation(health.core?.state, Boolean(sessionId), Boolean(activeThread))) return;
    setVoiceMode(false);
    let cancelled = false;
    void (async () => {
      try {
        await releaseVoiceInput();
        if (cancelled || activeWorkspaceTab.kind !== 'chat' || !activeWorkspaceTab.sessionId || !activeThread ||
            (activeWorkspaceTab.threadId !== null && activeWorkspaceTab.threadId !== activeThread.id)) return;
        await bindVoiceConversation(activeWorkspaceTab.sessionId);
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
  }, [activeThread?.id, activeWorkspaceTab.id, conversationRetry, health.core?.state, refresh, voiceInputEnabled]);

  /** Add a blank session tab and keep the workspace route visible. */
  const createChat = (): void => {
    setWorkspaceTabs((current) => addChatTab(current, activeThreadId));
    setRoute('live');
  };

  /**
   * Open, or focus, exactly one center tab for a saved conversation.
   *
   * Rust claims the worktree's durable restore pointer and returns the first
   * transcript page in one call, so the conversation a person opens is the one
   * a later restart returns to. The snapshot seeds the view before any coding
   * agent is contacted; native resume only starts after that history is on
   * screen, and its failure leaves saved history readable.
   */
  const openSavedConversation = (item: ConversationListItem): void => {
    if (!activeThread) return;
    const threadId = activeThread.id;
    setRoute('live');
    void openHarnessConversation(item.conversationId).then((snapshot) => {
      setRestoredConversationSnapshots((current) => ({
        ...current,
        [snapshot.binding.id]: snapshot,
      }));
      setWorkspaceTabs((current) => openStoredChatTab(current, {
        id: snapshot.binding.id,
        threadId: snapshot.binding.threadId,
        title: snapshot.binding.title,
        harnessId: snapshot.binding.harnessId,
        selectedModelId: snapshot.binding.selectedModelId,
      }));
      attemptNativeResume(snapshot.binding.id);
    }).catch(() => {
      // The conversation could not be opened at all, so no tab was created and
      // no durable pointer moved. Report it only while the person is still in
      // the worktree they clicked in.
      if (threadId === activeThreadIdRef.current) {
        setRepositoryFlowError('Conversation history could not be loaded. Try again.');
      }
    });
  };

  /** Native-session recovery is explicit. The replacement keeps the selected
   * harness/model but never transfers old conversation text into it. */
  const startNewHarnessChat = (harnessId: string, selectedModelId: string | null): void => {
    if (!activeThread) return;
    setWorkspaceTabs((current) => addHarnessDraftChat(current, {
      threadId: activeThread.id,
      harnessId,
      selectedModelId,
    }));
    setRoute('live');
  };

  /** Dismiss one tab. Chat dismissal detaches only the view and voice claim. */
  const closeWorkspaceTab = (id: string): void => {
    const tab = workspaceTabs.tabs.find((item) => item.id === id);
    if ((tab?.kind === 'edit' || tab?.kind === 'diff') && tab.dirty && !window.confirm(`Discard unsaved changes to ${tab.title}?`)) return;
    if (id === workspaceTabs.activeId) void releaseVoiceInput();
    if (tab?.kind === 'chat' && tab.sessionId) {
      const dismissal = chatTabDismissal(tab);
      if (dismissal.unbindVoice) void unbindVoiceConversation(tab.sessionId);
    }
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
        error: errorMessage(error),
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
    const originalPath = originalPathForChange(change);
    const original = basis === 'base' && activeRepository
      ? getGitFileAtBase(activeThread.worktreePath, activeRepository.baseBranch, originalPath)
      : getGitFileAtHead(activeThread.worktreePath, originalPath);
    void Promise.all([original, modified])
      .then(([original, loaded]) => setWorkspaceTabs((current) => updateDiffTab(current, path, {
        original: original ?? '', content: loaded.content, savedContent: loaded.content,
        language: loaded.language, dirty: false, error: null,
      })))
      .catch((error: unknown) => setWorkspaceTabs((current) => updateDiffTab(current, path, {
        error: errorMessage(error),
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

  /** Final voice transcript events may be replayed while the audio boundary
   * reconnects. Keep a small in-memory idempotency window so one spoken task
   * produces at most one harness turn in this renderer lifetime. */
  const deliveredVoiceTranscriptIds = useRef(new Set<string>());

  /** Ensure the visible worktree has one real Harness Host conversation.
   * A renderer never supplies a worktree path: the Tauri command derives it
   * from this thread id and the signed-in user before it starts a harness. */
  const ensureHarnessSession = async (harnessId: string, modelId: string | null) => {
    if (!activeThread) throw new Error('Choose an active worktree before starting a coding conversation.');
    let chat = activeWorkspaceTab.kind === 'chat'
      ? activeWorkspaceTab
      : createUntitledChat(activeThread.id);
    if (chat.threadId !== activeThread.id) chat = { ...chat, threadId: activeThread.id };

    if (chat.sessionId && chat.harnessId === harnessId && chat.selectedModelId === modelId) {
      const cached = harnessReadyByConversation.current[chat.sessionId];
      if (cached) return cached;
      const ready = await resumeHarnessSession(chat.sessionId);
      harnessReadyByConversation.current[chat.sessionId] = ready;
      return ready;
    }

    // A bound conversation is immutable. Choosing another harness or a
    // new-session-only model starts a separate tab, never a silent rebind or
    // context transfer of the conversation the person was viewing.
    if (chat.sessionId) chat = createUntitledChat(activeThread.id);

    const ready = await createHarnessSession(activeThread.id, harnessId, modelId);
    harnessReadyByConversation.current[ready.binding.sessionId] = ready;
    setWorkspaceTabs((current) => {
      const hasChat = current.tabs.some((tab) => tab.id === chat.id);
      const withChat = hasChat
        ? current
        : { tabs: [...current.tabs, chat], activeId: chat.id };
      return bindHarnessChat(withChat, chat.id, {
        id: ready.binding.sessionId,
        harnessId: ready.binding.harnessId,
        modelId: ready.binding.modelId,
      });
    });
    return ready;
  };

  /** Send an exact user task to the selected harness after its native session
   * has been created or resumed through the Rust-owned lifecycle boundary. */
  const submitHarnessText = async (text: string, ready: Awaited<ReturnType<typeof ensureHarnessSession>>): Promise<void> => {
    await sendHarnessText(ready.binding.sessionId, text);
  };

  const ensureWorkHarnessSession = async (
    scopeId: string | null,
    harnessId: string,
    modelId: string | null,
    reuseActiveConversation: boolean,
  ): Promise<Awaited<ReturnType<typeof createHarnessSession>>> => {
    if (!scopeId) throw new Error('Work is still loading. Try again in a moment.');
    const existingHarnessId = activeWorkSnapshot?.binding.harnessId ?? activeWorkReady?.binding.harnessId;
    const existingModelId = activeWorkSnapshot?.binding.selectedModelId ?? activeWorkReady?.binding.modelId;
    const existing = reuseActiveConversation && activeWorkConversationId
      && existingHarnessId === harnessId
      && existingModelId === modelId
      ? activeWorkConversationId
      : null;
    if (existing) {
      const cached = harnessReadyByConversation.current[existing];
      if (cached) return cached;
      const ready = await resumeHarnessSession(existing);
      harnessReadyByConversation.current[existing] = ready;
      return ready;
    }
    const pending = workPendingReadyRef.current;
    if (pending?.binding.threadId === scopeId
      && pending.binding.harnessId === harnessId
      && pending.binding.modelId === modelId) {
      return pending;
    }
    const ready = await createHarnessSession(scopeId, harnessId, modelId);
    harnessReadyByConversation.current[ready.binding.sessionId] = ready;
    workPendingReadyRef.current = ready;
    return ready;
  };

  const submitWorkHarnessText = async (
    text: string,
    ready: Awaited<ReturnType<typeof createHarnessSession>>,
  ): Promise<void> => {
    await sendHarnessText(ready.binding.sessionId, text);
    if (workPendingReadyRef.current?.binding.sessionId === ready.binding.sessionId) {
      workPendingReadyRef.current = null;
    }
    const target = workTargetKey('task', ready.binding.sessionId);
    activeWorkTargetRef.current = target;
    setActiveWorkTarget(target);
    setMode('work');
    setRoute('live');
    try {
      const snapshot = await openHarnessConversation(ready.binding.sessionId);
      setRestoredConversationSnapshots((current) => ({
        ...current,
        [snapshot.binding.id]: snapshot,
      }));
    } catch (error) {
      setWorkWorkspaceError(errorMessage(error));
    }
    await refreshWorkWorkspace();
  };

  const renderWorkComposer = (
    scopeId: string | null,
    layout: 'home' | 'docked',
    reuseActiveConversation: boolean,
  ): React.JSX.Element => {
    const activeHarnessId = reuseActiveConversation
      ? activeWorkSnapshot?.binding.harnessId ?? activeWorkReady?.binding.harnessId ?? null
      : null;
    const activeModelId = reuseActiveConversation
      ? activeWorkSnapshot?.binding.selectedModelId ?? activeWorkReady?.binding.modelId ?? null
      : null;
    return (
      <HarnessComposer
        layout={layout}
        placeholder="What would you like to do?"
        activeHarnessId={activeHarnessId}
        activeModelId={activeModelId}
        activeConversationId={reuseActiveConversation ? activeWorkConversationId : null}
        isWorking={reuseActiveConversation && !!activeWorkConversationId
          && ['working', 'creating'].includes(harnessConversationStates[activeWorkConversationId] ?? '')}
        isUnavailable={!scopeId || storageHealth === 'stalled' || (reuseActiveConversation && !!activeWorkConversationId
          && ((!activeWorkSnapshot && !activeWorkReady)
            || harnessConversationStates[activeWorkConversationId] === 'quarantined'))}
        onLoadModels={async (harnessId) => {
          if (!scopeId) throw new Error('Work is still loading. Try again in a moment.');
          return (await getHarnessModels(scopeId, harnessId)).models;
        }}
        onEnsureSession={(harnessId, modelId) => ensureWorkHarnessSession(
          scopeId,
          harnessId,
          modelId,
          reuseActiveConversation,
        )}
        onSubmitText={submitWorkHarnessText}
        onInvokeCommand={async (conversationId, commandId, commandSlash, argumentText) => {
          await invokeHarnessCommand(conversationId, commandId, commandSlash, argumentText);
          if (workPendingReadyRef.current?.binding.sessionId === conversationId) {
            workPendingReadyRef.current = null;
          }
          const target = workTargetKey('task', conversationId);
          activeWorkTargetRef.current = target;
          setActiveWorkTarget(target);
          setMode('work');
          setRoute('live');
          try {
            const snapshot = await openHarnessConversation(conversationId);
            setRestoredConversationSnapshots((current) => ({
              ...current,
              [snapshot.binding.id]: snapshot,
            }));
          } catch (error) {
            setWorkWorkspaceError(errorMessage(error));
          }
          await refreshWorkWorkspace();
        }}
        onInterrupt={async (conversationId) => {
          await interruptHarnessSession(conversationId);
        }}
        {...(layout === 'docked' ? { onSelectionChange: (harnessId: string | null) => setWorkComposerHarnessId(harnessId) } : {})}
        onOpenAgentSettings={() => navigate('settings:agents')}
      />
    );
  };

  const submitVoiceHarnessText = async (text: string, harnessId: string, modelId: string | null): Promise<void> => {
    const ready = await ensureHarnessSession(harnessId, modelId);
    await submitHarnessText(text, ready);
  };

  // Voice carries task text only. Harness and model remain explicit workspace
  // controls, so no spoken phrase can change a coding agent or session.
  useCoreEvent('voice:transcript', ({ messageId, text }) => {
    if (!text.trim()) return;
    if (activeWorkspaceTab.kind !== 'chat') return;
    if (!activeWorkspaceTab.harnessId) return;

    const delivered = deliveredVoiceTranscriptIds.current;
    if (delivered.has(messageId)) return;
    delivered.add(messageId);
    if (delivered.size > 256) {
      const oldest = delivered.values().next().value;
      if (oldest) delivered.delete(oldest);
    }

    void submitVoiceHarnessText(
      text,
      activeWorkspaceTab.harnessId,
      activeWorkspaceTab.selectedModelId,
    ).catch(() => {
      // The transcript remains durable in the voice history. The person can
      // retry its task from the harness conversation rather than losing speech.
    });
  });

  // Shared reading-column shell: session pane, static pages, and alerts all
  const workspaceTitle = mode === 'work'
    ? activeWorkRepository?.name ?? (activeWorkTarget?.startsWith('task:') ? workState.tasks.find((task) => activeWorkTarget === workTargetKey('task', task.id))?.title : 'Work') ?? 'Work'
    : activeWorkspaceTab.title;
  const cadenceTitle = cadenceRoute?.kind === 'kanban' ? 'Kanban' : cadenceRoute?.kind === 'artifacts' ? 'Artifacts' : cadenceRoute?.kind === 'new' ? 'New work' : cadenceRoute && 'taskId' in cadenceRoute ? cadenceState.tasks.find((task) => task.id === cadenceRoute.taskId)?.title ?? 'Cadence' : null;
  const windowTitle = isSettingsRoute
    ? 'Settings - Exec'
    : isLive ? `${workspaceTitle} - Exec` : isHome ? 'Exec' : `${cadenceTitle ?? pageSpec?.title ?? 'Exec'} - Exec`;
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
          {/* One control, two directions. Settings is a full-window page, so the
              chrome that opened it is also where it closes: a second bar inside
              the page could only repeat this button and the title beside it. */}
          <button
            className={`flex h-7 w-7 items-center justify-center rounded-sm transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground ${isSettingsRoute ? 'bg-muted text-foreground' : 'text-muted-foreground'}`}
            aria-label={isSettingsRoute ? 'Close settings' : 'Settings'}
            title={isSettingsRoute ? 'Close settings (Esc)' : 'Settings'}
            aria-pressed={isSettingsRoute}
            onClick={() => (isSettingsRoute ? closeSettings() : navigate('settings'))}
          >
            <Icon icon={isSettingsRoute ? EndGlyph : SettingsGlyph} size="sm" color="inherit" />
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
        onWorkLoadMore={() => void loadMoreWorkProjects()}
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
      {workWorkspaceError && mode === 'work' && (
        <div className="fixed left-1/2 top-12 z-[90] w-[min(520px,calc(100vw-32px))] -translate-x-1/2 shadow-floating">
          <Banner
            status="error"
            title="Work could not be updated"
            description={workWorkspaceError}
            container="card"
            isDismissable
            onDismiss={() => setWorkWorkspaceError(null)}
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
        {storageHealth !== 'healthy' && (
          <Banner
            status="warning"
            title="Saving is taking longer than usual."
            description={storageHealth === 'stalled'
              ? 'Your work remains visible. New tasks will be available after local saving resumes.'
              : 'Your work remains visible while Exec waits for local storage.'}
            container="section"
          />
        )}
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
              projects={workState.repositories}
              selectedProjectId={selectedWorkProjectId}
              onProjectChange={setSelectedWorkProjectId}
              onOpenProfile={() => navigate('profile')}
              onCreateProject={() => setWorkCreateRepositoryOpen(true)}
              composer={renderWorkComposer(
                selectedWorkProjectId ?? workState.inboxScopeId,
                'home',
                false,
              )}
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
            activeWorkTask ? (
              <HarnessThreadView
                key={activeWorkTask.id}
                conversationId={activeWorkTask.id}
                initialSnapshot={activeWorkSnapshot}
                resumeState={conversationResumeStates[activeWorkTask.id]}
                bottomInset={composerClearance.height + composerClearance.gap}
                onReconnect={async () => {
                  setConversationResumeStates((current) => ({ ...current, [activeWorkTask.id]: 'resuming' }));
                  try {
                    const ready = await resumeHarnessSession(activeWorkTask.id);
                    harnessReadyByConversation.current[activeWorkTask.id] = ready;
                    setConversationResumeStates((current) => {
                      const next = { ...current };
                      delete next[activeWorkTask.id];
                      return next;
                    });
                  } catch (error) {
                    setConversationResumeStates((current) => ({ ...current, [activeWorkTask.id]: 'failed' }));
                    throw error;
                  }
                }}
                onStartNewChat={() => {
                  setWorkDraftScopeId(activeWorkTask.scopeId);
                  activeWorkTargetRef.current = null;
                  setActiveWorkTarget(null);
                  setWorkComposerHarnessId(null);
                }}
                onStateChange={(state) => {
                  setHarnessConversationStates((current) => current[activeWorkTask.id] === state
                    ? current
                    : { ...current, [activeWorkTask.id]: state });
                  if (['ready', 'idle', 'failed', 'closed'].includes(state)) void refreshWorkWorkspace();
                }}
              />
            ) : activeWorkRepository ? (
              <WorkRepositoryPage
                project={activeWorkRepository}
                tasks={workState.tasks.filter((task) => task.repositoryId === activeWorkRepository.id)}
                detail={workProjectDetails[activeWorkRepository.id] ?? null}
                contextSupport={workComposerHarnessId === null
                  ? 'unselected'
                  : workComposerHarnessId === 'codex' ? 'supported' : 'unsupported'}
                onOpenTask={(taskId) => openWorkTarget(workTargetKey('task', taskId))}
                onSaveInstructions={saveActiveWorkInstructions}
                onAddContext={addActiveWorkContext}
                onRemoveContext={removeActiveWorkContext}
              />
            ) : (
              <div className="flex h-full items-center justify-center px-6 text-center">
                <p className="text-[13px] text-muted-foreground">
                  Choose an agent below and send a task to begin.
                </p>
              </div>
            )
          ) : activeWorkspaceTab.kind === 'chat' ? (
            <div className="h-full w-full min-w-0">
              {activeWorkspaceTab.sessionId ? (
                <HarnessThreadView
                  key={activeWorkspaceTab.sessionId}
                  conversationId={activeWorkspaceTab.sessionId}
                  initialSnapshot={restoredConversationSnapshots[activeWorkspaceTab.sessionId]}
                  resumeState={conversationResumeStates[activeWorkspaceTab.sessionId]}
                  bottomInset={composerClearance.height + composerClearance.gap}
                  onReconnect={async () => {
                    const conversationId = activeWorkspaceTab.sessionId!;
                    setConversationResumeStates((current) => ({ ...current, [conversationId]: 'resuming' }));
                    try {
                      const ready = await resumeHarnessSession(conversationId);
                      harnessReadyByConversation.current[conversationId] = ready;
                      setConversationResumeStates((current) => {
                        const next = { ...current };
                        delete next[conversationId];
                        return next;
                      });
                    } catch (error) {
                      setConversationResumeStates((current) => ({ ...current, [conversationId]: 'failed' }));
                      throw error;
                    }
                  }}
                  onStartNewChat={() => {
                    if (!activeWorkspaceTab.harnessId) return;
                    startNewHarnessChat(activeWorkspaceTab.harnessId, activeWorkspaceTab.selectedModelId);
                  }}
                  onOpenOutput={(output) => setWorkspaceTabs((current) => openOutputTab(current, {
                    ...output,
                    conversationId: activeWorkspaceTab.sessionId!,
                  }))}
                  onStateChange={(state) => setHarnessConversationStates((current) => {
                    const conversationId = activeWorkspaceTab.sessionId!;
                    return current[conversationId] === state ? current : { ...current, [conversationId]: state };
                  })}
                />
              ) : (
                <div className="flex h-full items-center justify-center text-center">
                  <p className="type-caption text-muted-foreground">Choose a coding agent and send a task to start this conversation.</p>
                </div>
              )}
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
          ) : activeWorkspaceTab.kind === 'output' ? (
            <OutputView
              tab={activeWorkspaceTab}
              bottomInset={composerClearance.height + composerClearance.gap}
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
        <section className="min-h-0 flex-1 overflow-hidden" hidden={isHome || isLive || isSettingsRoute || !!cadenceRoute}>
          {route === 'memory' ? (
            <div className="h-full overflow-y-auto px-8 py-6"><MemoryPage /></div>
          ) : (
            <div className="h-full overflow-y-auto px-8 py-6">
              <div className="mx-auto w-full max-w-[720px]">
                {pageSpec ? (
                  <PlaceholderPage spec={pageSpec} />
                ) : null}
              </div>
            </div>
          )}
        </section>

        {/* Settings is a page, not a pane. It covers the window so no workspace
            chrome frames it, while the workspace stays mounted underneath and
            returns untouched on close. It yields to the recovery surface, which
            must never be obscured by a settings page. */}
        {isSettingsRoute && !coreUnavailable && (
          <div className="fixed inset-0 z-[70] pt-9" role="region" aria-label="Settings">
            <SettingsPage
              activeTab={settingsTabForRoute(route)}
              onTabChange={(tab) => setRoute(routeForSettingsTab(tab))}
              perms={perms}
              onClose={closeSettings}
            />
          </div>
        )}

        {coreUnavailable && (
          <div className="absolute inset-0 z-40 flex items-center justify-center bg-background/90 px-6" role="alert">
            <ExecRecovery onRestart={restartExec} onQuit={quitExec} />
          </div>
        )}

        {/* Blocking surfaces (gate/error) — float above the composer. */}
        <div className="pointer-events-none absolute inset-x-0 bottom-[104px] z-30 px-8">
          <div className="pointer-events-auto mx-auto w-full max-w-[720px]">
            {sessState === 'error' && err && (
              <div
                className="error-banner my-2 flex items-center gap-2.5 rounded-card border border-danger/45 bg-card px-2.5 py-2"
                role="alert"
              >
                <span className="type-caption flex-1 text-danger">{err.message}</span>
                {voiceUnavailable && (
                  <button type="button" className="type-button" onClick={() => void retryVoice()}>
                    Try again
                  </button>
                )}
                {err.fix_deeplink && (
                  <button className="type-button" onClick={() => navigate('perms')}>
                    Open Settings
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Workspace-owned voice anchor: follows the center column as either side
            panel opens, closes, or resizes. Visibility is not tied to window focus. */}
        {isLive && (
          <div
            ref={composerDockRef}
            className={
              'pointer-events-none absolute inset-x-0 bottom-0 z-20 flex min-w-0 flex-col items-center px-4 sm:px-6 ' +
              (voiceMode ? 'pb-5' : '')
            }
          >
            <div
              className={
                'pointer-events-auto flex w-full min-w-0 flex-col items-center ' +
                'max-w-[900px]'
              }
            >
              {mode === 'work' ? (
                renderWorkComposer(activeWorkScopeId, 'docked', !!activeWorkTask)
              ) : voiceMode ? (
                <VoiceCluster
                  state={sessState}
                  sessionId={liveSessionId}
                  muted={muted}
                  onMuteChange={(next) => {
                    setMuted(next);
                    void setVoiceMuted(next).catch(() => {
                      setMuted((current) => (current === next ? !next : current));
                    });
                  }}
                  onActivate={() => void (
                    sessState === 'error' && voiceUnavailable
                      ? retryVoice()
                      : sessState === 'idle'
                        ? wake('hands_free')
                        : cancel()
                  )}
                  onOpenWork={() => handleModeChange('work')}
                  onEscape={() => undefined}
                />
              ) : (
                <HarnessComposer
                  activeHarnessId={activeWorkspaceTab.kind === 'chat' ? activeWorkspaceTab.harnessId : null}
                  activeModelId={activeWorkspaceTab.kind === 'chat' ? activeWorkspaceTab.selectedModelId : null}
                  activeConversationId={activeWorkspaceTab.kind === 'chat' ? activeWorkspaceTab.sessionId : null}
                  isWorking={activeWorkspaceTab.kind === 'chat' && (harnessConversationStates[activeWorkspaceTab.sessionId ?? ''] === 'working' || harnessConversationStates[activeWorkspaceTab.sessionId ?? ''] === 'creating')}
                  isUnavailable={storageHealth === 'stalled' || (activeWorkspaceTab.kind === 'chat' && harnessConversationStates[activeWorkspaceTab.sessionId ?? ''] === 'quarantined')}
                  onLoadModels={async (harnessId) => {
                    if (!activeThread) throw new Error('Choose an active worktree before loading models.');
                    return (await getHarnessModels(activeThread.id, harnessId)).models;
                  }}
                  onEnsureSession={ensureHarnessSession}
                  onSubmitText={submitHarnessText}
                  onInvokeCommand={async (conversationId, commandId, commandSlash, argumentText) => {
                    await invokeHarnessCommand(conversationId, commandId, commandSlash, argumentText);
                  }}
                  onInterrupt={async (conversationId) => {
                    await interruptHarnessSession(conversationId);
                  }}
                  onEnterVoice={voiceInputEnabled ? () => setVoiceMode(true) : undefined}
                  onOpenAgentSettings={() => navigate('settings:agents')}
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
          onOpenUnsavedChange={openUnsavedWorkspaceChange}
          onResizeWidth={setRightWidth}
          activeConversationId={activeWorkspaceTab.kind === 'chat' ? activeWorkspaceTab.sessionId : null}
          conversationsVersion={conversationsVersion}
          onOpenConversation={openSavedConversation}
          onNewConversation={createChat}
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
installClerkDesktopBridge();
if (import.meta.env.VITE_CLERK_PUBLISHABLE_KEY) {
  installClerkFapiTransport(import.meta.env.VITE_CLERK_PUBLISHABLE_KEY);
}

/** Keep authentication in the currently visible Exec Console. A manual logout swaps
 * the entire workspace for the returning-user screen; it never leaves stale
 * account UI mounted underneath a second native window. */
function HubRoot(): React.JSX.Element {
  const publishableKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY;
  if (!publishableKey) {
    console.error("[auth] VITE_CLERK_PUBLISHABLE_KEY is not configured");
    return <main className="grid h-full place-items-center text-sm text-muted-foreground">Sign-in isn't available right now. Please try again.</main>;
  }

  return (
    <>
      <ReloadOnAuthSessionChange />
      <TauriClerkProvider publishableKey={publishableKey} signInFallbackRedirectUrl="/auth/">
        <ClerkSessionBridge continuous />
      {/* Keep the signed-in boundary boxless. #root owns the Console grid, so
          a DOM wrapper would place the entire shell in the sidebar column. */}
        {/* Every authenticated person needs one active Workspace before the
            Console is usable. The gate holds the window on a calm surface until
            the cloud snapshot resolves, so local projects never flash before
            the team boundary is known. */}
        <Show when="signed-in">
          <OrganizationProvider>
            <OrganizationGate>
              <CadenceProvider fixtureRepositoryIds={import.meta.env.DEV ? ['p-exec', 'p-tune'] : null}>
                <ExecConsoleApp />
              </CadenceProvider>
            </OrganizationGate>
          </OrganizationProvider>
        </Show>
        <Show when="signed-out">
          <main className="grid h-full place-items-center text-sm text-muted-foreground">Sign in to continue.</main>
        </Show>
      </TauriClerkProvider>
    </>
  );
}

/** Reload the Console so its Clerk instance re-reads the shared native client
 * whenever the native session signs in or out. The Console preloads signed-out
 * at startup and shares one Clerk client across windows, so a reload is the
 * reliable way to reflect a sign-in that completed in the auth window. */
function ReloadOnAuthSessionChange(): null {
  useCoreEvent('auth:session-changed', () => window.location.reload());
  return null;
}

createRoot(el).render(
  <StrictMode>
    <ThemeProvider>
      <HubRoot />
    </ThemeProvider>
  </StrictMode>,
);
