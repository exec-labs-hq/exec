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
import { Show, useClerk, useUser } from '@clerk/react';
import { StrictMode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  cancel,
  cancelOperation,
  createMarkdownWorkspaceFile,
  startClone,
  bindVoiceConversation,
  emitConsoleReady,
  getFileMetadata,
  getGitFileAtBase,
  getRepositoryDefaults,
  getGitFileAtHead,
  getHarnessModels,
  getCodingHarnessUsageReport,
  getState,
  startCreateThreadWorktree,
  startArchiveThreadWorktree,
  execClaimPlanImplementationWorktree,
  execPlanBaseDrift,
  execGetPlanImplementationWorktree,
  execReleaseUnusablePlanImplementationWorktree,
  execMaterializePlanImplementationSnapshot,
  execPrepareCurrentTask,
  archiveTaskConversation,
  isWindowFullscreen,
  loadTasks,
  loadWorkspace,
  openHarnessConversation,
  renameHarnessConversation,
  renameMarkdownWorkspaceFile,
  restoreHarnessConversation,
  onHarnessStorageHealth,
  onWindowResized,
  startWindowDragging,
  toggleWindowMaximize,
  pickFolder,
  readWorkspaceFile,
  reviewWorkspaceFindingView,
  restartExec,
  releaseVoiceInput,
  unbindVoiceConversation,
  agentSessionContinue,
  agentSessionResume,
  quitExec,
  cancelConsoleClose,
  startRegisterRepository,
  deleteRepository,
  startScaffold,
  createHarnessSession,
  closeHarnessSession,
  type AgentSessionReason,
  type AgentSessionSummary,
  type CodingHarnessUsageReport,
  invokeHarnessCommand,
  interruptHarnessSession,
  resumeHarnessSession,
  sendHarnessText,
  setVoiceMuted,
  retryVoice,
  writeWorkspaceFile,
  waitForOperation,
  wake,
} from '../shared/ipc.js';
import type { ConversationListItem, HarnessConversationSnapshot } from '../shared/ipc.js';
import type { RemotePlan } from '../shared/plan-types.js';
import type { ErrorPayload, SessionState } from '../shared/events.js';
import { errorMessage, type OperationSnapshot } from '../shared/operations.js';
import { conversationFailureDisposition, maySynchronizeConversation } from '../shared/conversation-recovery.js';
import { afterNextPaint, useCoreEvent, useEmitOnceAfterPaint, useServiceHealth } from '../shared/react/index.js';
import { ThemeProvider, useThemeMode } from '../shared/AppTheme.js';
import { execClerkAppearance } from '../shared/clerk-appearance.js';
import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Sidebar } from './Sidebar';
import { WorkspaceTabs } from './WorkspaceTabs.js';
import { WorkspaceTabContent } from './WorkspaceTabContent.js';
import { EmptyWorkspaceWelcome } from './EmptyWorkspaceWelcome.js';
import { MarkdownDocumentComposer } from './editor/MarkdownDocumentComposer.js';
import { useDocumentAgent } from './editor/useDocumentAgent.js';
import { originalPathForChange } from './diff-contracts.js';
import {
  closeTerminalThread,
  createTerminalSessionId,
  sendTerminalContinuation,
  sendTerminalPrompt,
} from './editor/TerminalPane.js';
import { reasonOf as agentSessionReasonOf } from './agent-sessions/agent-session-copy.js';
import { launchableTerminalAgents, useTerminalAgentCatalog } from './terminal-agent-catalog.js';
import {
  findTerminalAgentTab,
  launchPromptDeliverable,
  terminalPromptSlotId,
  type TerminalAgentTabRef,
  type TerminalPromptAgent,
} from './terminal-prompt.js';
import { useTerminalTabRetention, type RetainedTerminalTab } from './editor/useTerminalTabRetention.js';
import { ConsoleFallback } from './ConsoleFallback.js';
import { ExecErrorBoundary } from './ExecErrorBoundary.js';
import { HomePage } from './HomePage';
import { CadenceProvider, useCadence } from './cadence/CadenceProvider.js';
import { PlansPage } from './cadence/PlansPage.js';
import { composeLoopObjective } from '../shared/loop-types.js';
import { NotificationBell } from './notifications/NotificationBell.js';
import { NotificationInbox } from './notifications/NotificationInbox.js';
import { NotificationsPage } from './notifications/NotificationsPage.js';
import { NotificationProvider } from './notifications/useNotifications.js';
import { LoopsRoot } from './loops/LoopsRoot.js';
import { LoopsProvider } from './loops/useLoops.js';
import { OrchestrationProvider } from './orchestration/useOrchestration.js';
import { parseLoopsRoute } from './loops/loops-route.js';
import { ArchivedPlanPage } from './cadence/plan/ArchivedPlanPage.js';
import { ActivePlanWorkProvider, usePlanWorkContext } from './cadence/usePlanWorkContext.js';
import { PlanWorkStrip } from './PlanWorkStrip.js';
import { OrchestrationStripHost } from './orchestration/OrchestrationStripHost.js';
import { useOrchestration } from './orchestration/useOrchestration.js';
import { NavigationGuardProvider, useConfirmLeave } from './navigation-guard.js';
import { parseCadenceRoute } from './cadence/cadence-model.js';
import type { HomeWorkMode } from './HarnessComposer.js';
import type { PromptPastedTextAttachment } from './prompt-attachments.js';
import { useMultipleConversationTargets } from './conversation-targets.js';
import { resolveSessionTarget, type SessionTargetRequest } from './session-target.js';
import {
  FIX_REVIEW_FINDING_PROMPT,
  SEND_FAILURE_FALLBACK,
  reviewFindingContext,
  reviewFindingGroupContext,
  type ComposerContextItem,
  type ComposerSendFailure,
  type ComposerSubmitRequest,
} from './composer-context.js';
import { deriveTitle, normalizeRemote, slugify, UNTITLED_PLAN_TITLE } from './cadence/plan-identity.js';
import {
  admitPlanImplementation,
  ImplementationWorkspaceUnavailableError,
  PlanImplementationAlreadyRunningError,
} from './cadence/plan/plan-implementation-admission.js';
import { readPlanConversations } from './cadence/plan-conversations.js';
import { planMatchesRepository } from './cadence/plan-repository-match.js';
import { buildPlanImplementationPrompt, type PlanImplementationRequest } from './cadence/plan/plan-run.js';
import { HarnessThreadView } from './HarnessThreadView.js';
import { HarnessComposer } from './HarnessComposer.js';
import { useComposerClearance } from './useComposerClearance.js';
import {
  resolveWorkspaceComposerOwner,
  workspaceComposerDockInsets,
} from './workspace-composer-layout.js';
import { RightPanel, type ReviewFindingOpenRequest } from './RightPanel';
import {
  clampWorkspaceSplitLeftWidth,
  getWorkspaceSplitBounds,
  workspaceSplitLayoutFor,
  workspaceSplitLeftWidthForRatio,
  workspaceSplitRatioForLeftWidth,
} from './workspace-split-resize.js';
import { WorkspaceSplitResizeHandle } from './WorkspaceSplitResizeHandle.js';
import type { RepositoryAction } from './modals/RepositoryMenu.js';
import { OpenGitHubModal } from './modals/OpenGitHubModal.js';
import { QuickStartModal } from './modals/QuickStartModal.js';
import { ProgressModal } from './modals/ProgressModal.js';
import { ExecRecovery } from './ExecRecovery.js';
import { MemoryPage, PAGES, PlaceholderPage } from './Pages';
import { SettingsPage, routeForSettingsTab, settingsTabForRoute } from './SettingsPage.js';
import { UsageModal } from './usage/UsageModal.js';
import {
  emptyUsageOverview,
  usageLookbackDays,
  usageOverviewFromReport,
} from './usage/usage-report.js';
import type { UsageMetric, UsagePeriod, UsageScope } from './usage/usage-model.js';
import {
  getInitialWorkspace,
  latestRepositoryThread,
  type ChangeEntry,
  type FileNode,
  type Repository,
  type Thread,
} from './workspace-model';
import { emptyTaskState, mergeTaskPage, taskStateFromPage } from './task-model.js';
import {
  activateTab,
  addBoundHarnessChat,
  addHarnessDraftChat,
  bindHarnessChat,
  bindChatThread,
  chatTabDismissal,
  closeTab,
  createUntitledChat,
  emptyWorkspaceTabs,
  nameChatFromFirstMessage,
  openStoredChatTab,
  openDiffTab,
  openEditTab,
  openOutputTab,
  openReviewFindingTab,
  nextTerminalAgentTitle,
  openTerminalTab,
  openDraftMarkdownTab,
  openMarkdownTab,
  openPlanTab,
  getUnsavedWorkspaceChanges,
  renameTab,
  reconcileRenamedWorkspaceEntry,
  reconcileRenamedWorkspacePath,
  removeWorkspaceEntryTabs,
  toggleTabPinned,
  unsavedWorkspaceEntryTabCount,
  UNTITLED_CHAT_TITLE,
  updateDiffTab,
  updateDiffTabById,
  updateEditTab,
  updateMarkdownTab,
  type DiffWorkspaceTab,
  type EditWorkspaceTab,
  isSavedMarkdownTab,
  type MarkdownWorkspaceTab,
  type ReviewFindingContext,
  type UnsavedWorkspaceChange,
  type WorkspaceTab,
  pruneWorkspaceTabs,
  loadStoredWorkspaceTabs,
  saveStoredWorkspaceTabs,
  removeStoredWorkspaceTabs,
  MAX_WORKSPACE_TABS,
  MAX_RETAINED_TERMINALS,
} from './workspace-tabs.js';
import {
  openPromptDocuments,
  resolvePromptDocument,
  visiblePromptDocuments,
  type PromptDestinationOptions,
  type PromptTerminalTabOption,
} from './prompt-destination.js';
import { VoiceCluster } from '../shared/cluster/VoiceCluster.js';
import { ClerkSessionBridge } from '../shared/ClerkSessionBridge.js';
import { OrganizationProvider, useOrganization } from '../shared/OrganizationProvider.js';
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
  UsageGlyph,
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

const ALL_PROJECT_USAGE_SCOPE: UsageScope = { kind: 'all-projects' };

type WorkspaceSplit = {
  tabId: string;
  side: 'left' | 'right';
};

type WorkspaceRailVisibility = {
  sidebarOpen: boolean;
  filesPanelOpen: boolean;
};

// --- app component ---------------------------------------------------------------

/** The whole console: mirrored core snapshot in, rendered panes out. All state
 * here is a render input — the core owns every transition. */
function ExecConsoleApp(): React.JSX.Element {
  const { openUserProfile } = useClerk();
  // Owner identity for the empty-draft reuse check: a person only reopens their
  // own untitled draft, never someone else's in the same organization.
  const { user: currentUser } = useUser();
  /** Light/dark appearance, owned by ThemeProvider and toggled from the top bar. */
  const { mode: themeMode, toggle: toggleTheme } = useThemeMode();
  /** Which pane the user is looking at ('home', 'live', or a PAGES key). */
  /**
   * The route state setter, deliberately named so no call site can change the
   * route casually. Anything a person can trigger that unmounts a surface must
   * go through `withLeaveGuard` first; call this directly only where nothing
   * can be unmounted (a route that is already showing, or a settings tab).
   */
  const [route, setRouteDirect] = useState('home');
  const isHome = route === 'home';
  const isLive = route === 'live';
  const isSettingsRoute = route === 'settings'
    || route === 'skills'
    || route === 'voice'
    || route === 'perms'
    || route === 'notifications'
    || route.startsWith('settings:');
  /** One shared period keeps the compact modal and Settings report in sync. */
  const [usagePeriod, setUsagePeriod] = useState<UsagePeriod>('today');
  // Tokens are the dependable activity measure. Cost is optional because a
  // local coding agent may publish usage without a provider billing amount.
  const [usageMetric, setUsageMetric] = useState<UsageMetric>('tokens');
  /** Null keeps Usage closed. A project scope reuses the same report and modal. */
  const [usageScope, setUsageScope] = useState<UsageScope | null>(null);
  const [usageReport, setUsageReport] = useState<CodingHarnessUsageReport | null>(null);
  const [usageLoading, setUsageLoading] = useState(false);
  const [usageError, setUsageError] = useState<string | null>(null);
  const [usageRefresh, setUsageRefresh] = useState(0);
  const [taskState, setTaskState] = useState(emptyTaskState);
  const [activeTaskConversationId, setActiveTaskConversationId] = useState<string | null>(null);
  const activeTaskConversationRef = useRef<string | null>(null);
  activeTaskConversationRef.current = activeTaskConversationId;
  const [taskWorkspaceError, setTaskWorkspaceError] = useState<string | null>(null);
  const taskRefreshGeneration = useRef(0);
  const {
    createPlan,
    bindPlanWorktree,
    bindPlanRepository,
    getPlanBinding,
    plans,
  } = useCadence();
  /** SQLite-backed repository/thread metadata. The browser harness resolves the
   * same call from its in-memory fixture so both paths use one render flow. */
  const [workspace, setWorkspace] = useState(getInitialWorkspace);
  const [repositoryAction, setRepositoryAction] = useState<RepositoryAction | null>(null);
  const [repositoryDeleteTargetId, setRepositoryDeleteTargetId] = useState<string | null>(null);
  const [showQuitConfirm, setShowQuitConfirm] = useState(false);
  const [repositoryFlowError, setRepositoryFlowError] = useState<string | null>(null);
  const [repositoryFlowBusy, setRepositoryFlowBusy] = useState(false);
  const planImplementationStartingRef = useRef(false);
  const planTabOpeningRef = useRef(false);
  const [repositoryOperation, setRepositoryOperation] = useState<OperationSnapshot | null>(null);
  const [repositoryDefaultsRoot, setRepositoryDefaultsRoot] = useState('');
  const repositoryOperationRef = useRef<OperationSnapshot | null>(null);
  const [changesVersion, setChangesVersion] = useState(0);
  /** File-tree refresh is reserved for create, rename, and delete operations. */
  const [filesVersion, setFilesVersion] = useState(0);
  /** Dynamic chat/file tabs. The state helper guarantees one active tab. */
  const [workspaceTabs, setWorkspaceTabs] = useState(emptyWorkspaceTabs);
  /** DOM owned by RightPanel where the active Plan tab portals its inspector. */
  const [planInspectorHost, setPlanInspectorHost] = useState<HTMLDivElement | null>(null);
  const workspaceTabsRef = useRef(workspaceTabs);
  workspaceTabsRef.current = workspaceTabs;
  // The authoritative delegation snapshot, shared with the sidebar card and the
  // strips. The effect below opens a background tab for every delegated worker
  // in the active worktree, so a worker the parent started appears as an
  // ordinary chat tab without stealing focus.
  const { runsByThread: orchestrationRunsByThread } = useOrchestration();
  /** One moved tab may occupy the left or right half of the coding workspace. */
  const [workspaceSplit, setWorkspaceSplit] = useState<WorkspaceSplit | null>(null);
  /** A file the Files rail asked to open directly into a split half, addressed
   * by path until the tab that will hold it exists. At most one is pending. */
  const [pendingWorkspaceSplitFile, setPendingWorkspaceSplitFile] =
    useState<{ path: string; side: WorkspaceSplit['side'] } | null>(null);
  /** The physical left pane's proportion of a two-document center workspace. */
  const [workspaceSplitLeftRatio, setWorkspaceSplitLeftRatio] = useState<number | null>(null);
  const [workspaceSplitContainerWidth, setWorkspaceSplitContainerWidth] = useState(0);
  const workspaceSplitContainerRef = useRef<HTMLDivElement>(null);
  /**
   * The Markdown document the prompt box has been aimed at, if any.
   *
   * Only a deliberate choice is kept. It needs no clearing, because it holds
   * only while the centre is still rendering that document - see
   * `resolvePromptDocument`.
   */
  const [pinnedPromptDocumentId, setPinnedPromptDocumentId] = useState<string | null>(null);
  /** The open Terminal agent tab selected as this prompt box's destination. */
  const [pinnedPromptTerminalTabId, setPinnedPromptTerminalTabId] = useState<string | null>(null);
  /** Bumped when a plan run is admitted, so the strip is right immediately. */
  const [planWorkWake, setPlanWorkWake] = useState(0);
  const [planBaseDrift, setPlanBaseDrift] = useState<{
    threadId: string;
    plannedCommit: string;
    currentCommit: string;
  } | null>(null);
  useEffect(() => {
    if (route !== 'live') setPlanBaseDrift(null);
  }, [route]);
  const [restoredConversationSnapshots, setRestoredConversationSnapshots] = useState<Record<string, HarnessConversationSnapshot>>({});
  const [harnessConversationStates, setHarnessConversationStates] = useState<Record<string, string>>({});
  const [conversationResumeStates, setConversationResumeStates] = useState<Record<string, 'resuming' | 'failed'>>({});
  /** Bumped when durable conversation metadata may have moved, so the saved
   * conversation list refreshes from page one and merges by id. */
  const [conversationsVersion, setConversationsVersion] = useState(0);
  const [storageHealth, setStorageHealth] = useState<'healthy' | 'degraded' | 'stalled'>('healthy');
  const workspaceTabsByThreadRef = useRef<Record<string, ReturnType<typeof emptyWorkspaceTabs>>>({});
  const harnessReadyByConversation = useRef<Record<string, Awaited<ReturnType<typeof createHarnessSession>>>>({});
  /** One ACP resume per durable conversation. Both background restoration and
   * a message sent immediately after opening the chat await this same promise. */
  const pendingHarnessResumeByConversation = useRef<Record<string, Promise<Awaited<ReturnType<typeof createHarnessSession>>> | undefined>>({});
  /**
   * Background preparation has one moving target. Opening several saved chats
   * while the page is settling must not launch every agent: only the chat that
   * remains active, or was opened most recently, is warmed when the app is
   * idle.
   */
  const pendingManagedWarmConversationId = useRef<string | null>(null);
  const cancelPendingManagedWarm = useRef<(() => void) | null>(null);
  const taskPendingReadyRef = useRef<Awaited<ReturnType<typeof createHarnessSession>> | null>(null);
  const resumedConversationIds = useRef(new Set<string>());
  /** Both outer rails share this state so split mode can keep them exclusive. */
  const [workspaceRailVisibility, setWorkspaceRailVisibility] = useState<WorkspaceRailVisibility>({
    sidebarOpen: true,
    filesPanelOpen: true,
  });
  const { sidebarOpen, filesPanelOpen: rightPanel } = workspaceRailVisibility;
  /** Monotonic request so a completion card can select the Git Changes tab. */
  const [gitChangesRequest, setGitChangesRequest] = useState(0);
  /** Monotonic request so a completion card can open the AI review directly. */
  const [reviewRequest, setReviewRequest] = useState(0);
  /** Right-panel width in px, driven by the drag-to-resize handle. */
  const [rightWidth, setRightWidth] = useState(328);
  /** Left command-rail width in px, driven by its right-edge resize handle. */
  const [sidebarWidth, setSidebarWidth] = useState(238);
  // Native fullscreen hides the macOS traffic lights, so the top chrome drops
  // its 76px light-clearance and left-aligns its controls (flex-start).
  const [isFullscreen, setIsFullscreen] = useState(false);
  /** Voice thread the editor is pointed at after the user opens one. */
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  /** The worktree a late async result must still belong to before it reports. */
  const activeThreadIdRef = useRef<string | null>(null);
  // A cross-worktree conversation open parked until its worktree is active.
  const pendingWorkerConversationRef = useRef<{ threadId: string; conversationId: string } | null>(
    null,
  );
  activeThreadIdRef.current = activeThreadId;
  /** The Home prompt targets a repository even when that repository has no
   * existing thread. The selected work mode owns the decision to create a
   * worktree. */
  const [homeRepositoryId, setHomeRepositoryId] = useState<string | null>(null);
  /** Increments whenever repository-scoped work opens Home and needs the
   * existing composer to reclaim focus after the route changes. */
  const [homeComposerFocusRequest, setHomeComposerFocusRequest] = useState(0);
  /** The agent and model chosen in the Home composer. Free flow uses that
   * explicit selection when it starts a coding session. */
  const [homeAgent, setHomeAgent] = useState<{ harnessId: string | null; modelId: string | null }>(
    { harnessId: null, modelId: null },
  );
  const [homeWorkMode, setHomeWorkMode] = useState<HomeWorkMode>('plan');
  // What Home typed, handed to the Loop form. Held here rather than pushed
  // through the route so a sentence somebody wrote is never in a URL, and it is
  // cleared as soon as the form has taken it.
  const [loopDraft, setLoopDraft] = useState<{
    objective: string;
    projectId: string;
    notice?: string;
  } | null>(null);
  // Identity-stable so the composer's selection effect does not re-run on every
  // parent render, and value-stable so an unchanged selection cannot re-render.
  const handleHomeAgentChange = useCallback((harnessId: string | null, modelId: string | null): void => {
    setHomeAgent((current) => current.harnessId === harnessId && current.modelId === modelId
      ? current
      : { harnessId, modelId });
  }, []);
  /**
   * The Terminal agent chosen in the Home composer, or null for a chat agent.
   *
   * Home captures rather than sends, so the target has to be remembered until
   * the outcome arrives. Identity- and value-stable for the same reasons as the
   * chat selection above.
   */
  const [homeTerminalAgent, setHomeTerminalAgent] = useState<TerminalPromptAgent | null>(null);
  const handleHomeTerminalAgentChange = useCallback((agent: TerminalPromptAgent | null): void => {
    setHomeTerminalAgent((current) => current?.id === (agent?.id ?? null) ? current : agent);
    // Choosing a Terminal agent is choosing how to work: it runs the outcome in
    // a terminal, so the mode on screen says Free flow rather than Plan.
    if (agent) setHomeWorkMode('free-flow');
  }, []);
  /** One-shot text seeded into the next live composer. Free flow uses it only
   * when no agent was chosen upstream: the outcome arrives as an editable
   * draft and the person still picks the agent and model before anything runs. */
  const [pendingComposerText, setPendingComposerText] = useState('');
  /** Large clipboard pastes carried from Home when the person has not picked
   * an agent yet. The next workspace composer owns them until it sends or
   * removes their chips. */
  const [pendingComposerPastedText, setPendingComposerPastedText] = useState<
    PromptPastedTextAttachment[]
  >([]);
  /** Monotonic request from a review finding to reveal the text composer. */
  const [workspaceComposerFocusRequest, setWorkspaceComposerFocusRequest] = useState(0);
  // Attached prompt context, owned here because it outlives any one draft and
  // any one panel: a finding attached from the review must survive switching
  // destinations before it is sent.
  const [composerContext, setComposerContext] = useState<ComposerContextItem[]>([]);
  /** The latest ask handed to the workspace composer to send on its own. */
  const [composerSubmitRequest, setComposerSubmitRequest] = useState<ComposerSubmitRequest | null>(null);
  /**
   * The latest failure from a send the composer did not start.
   *
   * Speech reaches the harness by its own route, so without this a spoken task
   * could fail while the surface that owns every other send outcome stayed
   * silent.
   */
  const [composerSendFailure, setComposerSendFailure] = useState<ComposerSendFailure | null>(null);
  /** Reject a late finding lookup after a newer selection or thread switch. */
  const reviewFindingRequestId = useRef(0);
  /** Latest FSM state (live-card accent). */
  const [sessState, setSessState] = useState<SessionState>('idle');
  const [liveSessionId, setLiveSessionId] = useState<string | null>(null);
  // Tracks the live session id across events so the handler can detect a NEW
  // session without depending on render timing.
  const liveIdRef = useRef<string | null>(null);
  const { health, refresh, restartCore } = useServiceHealth();
  const voiceInputEnabled = health.audio !== undefined;
  const coreUnavailable = health.core?.state === 'unavailable';
  const coreRecovering = health.core?.state === 'recovering';
  const coreIncompatible = health.core?.state === 'incompatible';
  const [conversationSyncFailed, setConversationSyncFailed] = useState(false);
  const [conversationRetry, setConversationRetry] = useState(0);
  /** Error payload store; the banner shows while the FSM sits in 'error'. */
  const [err, setErr] = useState<ErrorPayload | null>(null);
  const voiceUnavailable = err?.message === "Voice isn't available right now. You can keep using text.";
  /** Mirrored engine-boundary microphone privacy state. */
  const [muted, setMuted] = useState(false);
  /** Input mode for the live workspace: voice panel (default) or text composer. */
  const [voiceMode, setVoiceMode] = useState(false);
  useEffect(() => {
    if (!activeThreadId) return;
    const pruned = pruneWorkspaceTabs(workspaceTabs, MAX_WORKSPACE_TABS);
    workspaceTabsByThreadRef.current[activeThreadId] = pruned;
    saveStoredWorkspaceTabs(activeThreadId, pruned);
  }, [activeThreadId, workspaceTabs]);

  /** Open a worktree's workspace. A caller that already created the harness
   * conversation passes `boundSession` so the opening chat tab carries its
   * identity from the first render, instead of mounting unbound and swapping
   * identity underneath the transcript. */
  const openThreadWorkspace = useCallback((
    threadId: string,
    fresh = false,
    boundSession?: { id: string; harnessId: string; modelId: string | null },
  ): void => {
    const currentThreadId = activeThreadIdRef.current;
    if (currentThreadId && currentThreadId !== threadId) {
      const pruned = pruneWorkspaceTabs(workspaceTabsRef.current, MAX_WORKSPACE_TABS);
      workspaceTabsByThreadRef.current[currentThreadId] = pruned;
      saveStoredWorkspaceTabs(currentThreadId, pruned);
    }
    setActiveTaskConversationId(null);
    setActiveThreadId(threadId);
    const existing = workspaceTabsByThreadRef.current[threadId];
    const tabs = fresh
      ? emptyWorkspaceTabs()
      : existing
        ?? loadStoredWorkspaceTabs(threadId)
        ?? emptyWorkspaceTabs();
    workspaceTabsByThreadRef.current[threadId] = tabs;
    const openedTabs = !boundSession
      ? tabs
      : addBoundHarnessChat(tabs, {
        threadId,
        sessionId: boundSession.id,
        harnessId: boundSession.harnessId,
        selectedModelId: boundSession.modelId,
      });
    setWorkspaceTabs(openedTabs);
    setRouteDirect('live');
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
      .catch(() => setRepositoryFlowError('Projects could not be loaded. Try again.'));
    void getRepositoryDefaults()
      .then((defaults) => {
        if (active) setRepositoryDefaultsRoot(defaults.repositoriesRoot);
      })
      .catch(() => setRepositoryFlowError('Project defaults could not be loaded. Try again.'));
    return () => {
      active = false;
    };
  }, []);

  const refreshTasks = useCallback(async (): Promise<void> => {
    const generation = ++taskRefreshGeneration.current;
    try {
      const page = await loadTasks();
      if (generation !== taskRefreshGeneration.current) return;
      setTaskState(taskStateFromPage(page));
      setTaskWorkspaceError(null);
    } catch (error) {
      if (generation === taskRefreshGeneration.current) setTaskWorkspaceError(errorMessage(error));
    }
  }, []);

  const loadMoreTasks = async (): Promise<void> => {
    if (!taskState.nextCursor) return;
    const generation = ++taskRefreshGeneration.current;
    try {
      const page = await loadTasks(taskState.nextCursor);
      if (generation !== taskRefreshGeneration.current) return;
      setTaskState((current) => mergeTaskPage(current, page));
    } catch (error) {
      if (generation === taskRefreshGeneration.current) setTaskWorkspaceError(errorMessage(error));
    }
  };

  useEffect(() => {
    void refreshTasks();
  }, [refreshTasks]);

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
    const showR = rightPanel && route === 'live' && activeThreadId !== null;
    root.dataset.rightpanel = showR ? 'on' : 'off';
    root.dataset.sidebar = sidebarOpen ? 'on' : 'off';
    // Inline variables drive the two resizers. Remove a hidden column's inline
    // value so its data-attribute 0px fallback can collapse it completely.
    if (sidebarOpen) root.style.setProperty('--col-side', `${sidebarWidth}px`);
    else root.style.removeProperty('--col-side');
    if (showR) root.style.setProperty('--col-right', `${rightWidth}px`);
    else root.style.removeProperty('--col-right');
  }, [activeThreadId, rightPanel, route, sidebarOpen, sidebarWidth, rightWidth]);

  /** Swap the content pane. `target`: 'live' | 'session:<id>' | a PAGES key.
   * Stored-session routes need a session store in the TS core (history note
   * above); until then a history row shows the live view's honest empty state
   * rather than pretending to have transcript data. */
  // --- navigation history (window back/forward) --------------------------------
  // A view = which route + which repository thread.
  type NavView = { route: string; threadId: string | null };
  type NavHistory = { stack: NavView[]; index: number };
  const historyRef = useRef<NavHistory>({
    stack: [{ route: 'home', threadId: activeThreadId }],
    index: 0,
  });
  // Version counter: bumping it re-renders so the arrows' enabled state updates.
  const [, setHistVer] = useState(0);

  /** Apply a view without touching history (used by back/forward). */
  const applyView = useCallback((v: { route: string; threadId: string | null }) => {
    const currentThreadId = activeThreadIdRef.current;
    if (currentThreadId && currentThreadId !== v.threadId) {
      const pruned = pruneWorkspaceTabs(workspaceTabsRef.current, MAX_WORKSPACE_TABS);
      workspaceTabsByThreadRef.current[currentThreadId] = pruned;
      saveStoredWorkspaceTabs(currentThreadId, pruned);
    }
    if (v.threadId) setActiveTaskConversationId(null);
    setActiveThreadId(v.threadId);
    if (v.threadId) {
      const existing = workspaceTabsByThreadRef.current[v.threadId];
      const tabs = existing
        ?? loadStoredWorkspaceTabs(v.threadId)
        ?? emptyWorkspaceTabs();
      workspaceTabsByThreadRef.current[v.threadId] = tabs;
      setWorkspaceTabs(tabs);
    }
    setRouteDirect(v.route);
  }, []);

  /** Start a new repository-backed task on Home. Work mode remains explicit in
   * the composer, so this never creates a worktree by itself. */
  const goHomeForNewWork = useCallback((repositoryId: string | null = null): void => {
    setHomeRepositoryId(repositoryId);
    setHomeWorkMode('plan');
    setHomeComposerFocusRequest((request) => request + 1);
    setActiveTaskConversationId(null);
    const view = { route: 'home', threadId: null };
    applyView(view);
    const h = historyRef.current;
    const cur = h.stack[h.index];
    if (!cur || cur.route !== 'home' || cur.threadId !== null) {
      const stack = h.stack.slice(0, h.index + 1);
      stack.push(view);
      historyRef.current = { stack, index: stack.length - 1 };
      setHistVer((n) => n + 1);
    }
  }, [applyView]);

  const confirmLeave = useConfirmLeave();

  /**
   * Run `action` only if the active surface is willing to be unmounted.
   * Every route change goes through here, so a surface with unsaved work has
   * exactly one place to defend itself rather than one per caller.
   */
  const withLeaveGuard = useCallback(
    (action: () => void) => {
      void confirmLeave().then((mayLeave) => {
        if (mayLeave) action();
      });
    },
    [confirmLeave],
  );

  const navigateNow = useCallback(
    (target: string) => {
      if (target === 'profile') {
        // One appearance for every Clerk surface, read from the live tokens so
        // the modal matches the current theme instead of Clerk's defaults.
        openUserProfile(execClerkAppearance());
        return;
      }
      if (target === 'new') {
        goHomeForNewWork();
        return;
      }
      // Resolve the target into a concrete view. Opening a voice thread points
      // the editor at it; legacy 'session:<id>' keeps the current thread; a page
      // key routes the content pane and keeps the current thread.
      const h = historyRef.current;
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
        historyRef.current = { stack, index: stack.length - 1 };
        setHistVer((n) => n + 1);
      }
    },
    [applyView, goHomeForNewWork, openThreadWorkspace, openUserProfile],
  );

  const navigate = useCallback(
    (target: string) => {
      // Opening the account modal does not unmount the surface behind it.
      if (target === 'profile') {
        navigateNow(target);
        return;
      }
      withLeaveGuard(() => navigateNow(target));
    },
    [navigateNow, withLeaveGuard],
  );

  /** Walk history back/forward by one step. */
  const goBack = useCallback(() => {
    withLeaveGuard(() => {
      const h = historyRef.current;
      if (h.index <= 0) return;
      h.index -= 1;
      const v = h.stack[h.index];
      if (v) applyView(v);
      setHistVer((n) => n + 1);
    });
  }, [applyView, withLeaveGuard]);
  const goForward = useCallback(() => {
    withLeaveGuard(() => {
      const h = historyRef.current;
      if (h.index >= h.stack.length - 1) return;
      h.index += 1;
      const v = h.stack[h.index];
      if (v) applyView(v);
      setHistVer((n) => n + 1);
    });
  }, [applyView, withLeaveGuard]);
  const activeHistory = historyRef.current;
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

  // The shell intercepts the Exec Console ✕ and asks us to confirm the quit
  // instead of silently backgrounding. Cancel keeps every task running; Quit
  // funnels through quit_exec -> app.exit(0) -> the RunEvent::Exit teardown.
  useCoreEvent('window:close-requested', () => setShowQuitConfirm(true));
  useCoreEvent('window:close-cancelled', () => setShowQuitConfirm(false));

  useCoreEvent('state:changed', (p) => {
    const live = p.session_id !== null && LIVE_STATES.has(p.state);
    setSessState(p.state);
    if (live) setRouteDirect((currentRoute) => (currentRoute === 'home' ? 'live' : currentRoute));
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

  /** Give a cloud plan read-only access to its registered repository. */
  const bindPlanRepositoryForPlan = async (plan: RemotePlan): Promise<void> => {
    if (getPlanBinding(plan.id)) return;
    const matchingRepositories = workspace.repositories.filter(
      (repository) => planMatchesRepository(plan, repository),
    );
    if (matchingRepositories.length !== 1) {
      throw new Error("Open this plan's repository in Exec, then try again.");
    }

    const repository = matchingRepositories[0]!;
    bindPlanRepository(plan.id, {
      planId: plan.id,
      repositoryId: repository.id,
      worktreePath: repository.path,
      slug: plan.slug,
      threadId: null,
    });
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

  /** A newly imported repository has no worktree yet. Keep it that way until
   * the person supplies an outcome and submits Plan or Free flow on Home. */
  const startNewWorkForImportedRepository = async (repository: Repository): Promise<void> => {
    setWorkspace((current) => ({
      ...current,
      repositories: [repository, ...current.repositories.filter((item) => item.id !== repository.id)],
    }));
    // This unmounts whatever surface is behind the import flow, so it asks too.
    if (!(await confirmLeave())) return;
    goHomeForNewWork(repository.id);
  };

  const openLocalRepository = async (): Promise<void> => {
    setRepositoryFlowError(null);
    const path = await pickFolder('Open Project');
    if (!path) return;
    setRepositoryFlowBusy(true);
    try {
      await startNewWorkForImportedRepository(await runRepositoryOperation(await startRegisterRepository(path)));
    } catch (error) {
      if (!(error instanceof Error && error.name === 'cancelled')) {
        setRepositoryFlowError(errorMessage(error));
      }
    } finally {
      setRepositoryFlowBusy(false);
    }
  };

  /** Free flow: create a real thread/worktree for the chosen repository and
   * open the standard coding workspace. No `.exec` is written on this path.
   *
   * With an agent carried from Home the outcome is a decision the person has
   * already made twice, on Home and again here, so this starts that
   * conversation and sends the outcome as its first turn. The session is
   * created against the new thread id explicitly rather than through
   * `ensureHarnessSession`, which reads the active worktree from render state
   * that has not applied yet at this point.
   *
   * Without an agent - the sidebar New entry has no agent picker - nothing is
   * sent. The outcome is seeded as an editable draft and the person chooses an
   * agent in the workspace composer, so no agent is ever picked on their
   * behalf. */
  const startFreeFlow = async (
    repositoryId: string,
    prompt: string,
    agent: { harnessId: string; modelId: string | null } | null,
    pastedText: readonly PromptPastedTextAttachment[] = [],
    displayText: string = prompt,
  ): Promise<void> => {
    const outcome = prompt.trim();
    const displayOutcome = displayText.trim();
    if ((!outcome && pastedText.length === 0) || !displayOutcome || repositoryFlowBusy) return;
    setRepositoryFlowBusy(true);
    setRepositoryFlowError(null);
    try {
      const thread = await runRepositoryOperation(await startCreateThreadWorktree(repositoryId, ''));
      setWorkspace((current) => ({ ...current, threads: [thread, ...current.threads] }));
      if (!agent) {
        setPendingComposerText(outcome);
        setPendingComposerPastedText([...pastedText]);
        openThreadWorkspace(thread.id, true);
        return;
      }
      const ready = await createHarnessSession(thread.id, agent.harnessId, agent.modelId);
      harnessReadyByConversation.current[ready.binding.sessionId] = ready;
      // Send before navigating. A failure then keeps the person on the choice
      // screen with the outcome still typed, rather than opening a workspace
      // whose transcript is silently empty.
      await sendHarnessText(ready.binding.sessionId, outcome, pastedText, displayOutcome);
      openThreadWorkspace(thread.id, true, {
        id: ready.binding.sessionId,
        harnessId: ready.binding.harnessId,
        modelId: ready.binding.modelId,
      });
      // Free flow sends the outcome itself, so it names the chat itself too.
      // Queued after the tabs above, so it observes the bound chat.
      setWorkspaceTabs((current) => nameChatFromFirstMessage(current, ready.binding.sessionId, displayOutcome));
    } catch (error) {
      if (!(error instanceof Error && error.name === 'cancelled')) {
        setRepositoryFlowError(errorMessage(error));
      }
    } finally {
      setRepositoryFlowBusy(false);
    }
  };

  /**
   * Home entry aimed at a Terminal agent: one worktree, one terminal, the
   * outcome delivered into it.
   *
   * The terminal is opened here rather than when the agent was chosen, so
   * choosing one on Home never spawns a process. The agent runs as it is
   * configured - a terminal program owns its own model choice - which is why no
   * model travels with this.
   */
  const startTerminalAgentFlow = async (
    repositoryId: string,
    agent: TerminalPromptAgent,
    prompt: string,
  ): Promise<void> => {
    const outcome = prompt.trim();
    if (!outcome || repositoryFlowBusy) return;
    setRepositoryFlowBusy(true);
    setRepositoryFlowError(null);
    try {
      const thread = await runRepositoryOperation(await startCreateThreadWorktree(repositoryId, ''));
      setWorkspace((current) => ({ ...current, threads: [thread, ...current.threads] }));
      openThreadWorkspace(thread.id, true);
      // A brand new worktree has no terminal, so this is always a first
      // message: it is carried by the launch wherever the agent accepts one.
      if (agent.acceptsLaunchPrompt && launchPromptDeliverable(outcome)) {
        openTerminalAgentTab(thread, agent, outcome);
        return;
      }
      const target = openTerminalAgentTab(thread, agent);
      // The terminal is being created as this runs, so the send waits for it.
      // A failure surfaces on Home, beside the outcome that was typed.
      await sendTerminalPrompt(target.threadId, target.slotId, agent.name, outcome);
    } catch (error) {
      if (!(error instanceof Error && error.name === 'cancelled')) {
        setRepositoryFlowError(errorMessage(error));
      }
    } finally {
      setRepositoryFlowBusy(false);
    }
  };

  /** Plan flow: create or resolve a worktree, register a cloud plan bound to it, and
   * open the live plan.md editor. The worktree binding stays device-local; only
   * portable facts (repository identity, branch, slug) go to the cloud. */
  const startPlanFlow = async (
    repositoryId: string,
    prompt: string,
    targetThread?: Thread | null,
  ): Promise<void> => {
    const repository = workspace.repositories.find((item) => item.id === repositoryId);
    if (!repository) return;
    setRepositoryFlowBusy(true);
    setRepositoryFlowError(null);
    try {
      const thread = targetThread ?? await runRepositoryOperation(await startCreateThreadWorktree(repositoryId, ''));
      if (!targetThread) {
        setWorkspace((current) => ({ ...current, threads: [thread, ...current.threads] }));
      }
      const title = deriveTitle(prompt);
      const planId = `plan_${crypto.randomUUID().replace(/-/g, '')}`;
      const slug = `${slugify(title)}-${planId.slice(-6)}`;
      const { canonicalRemote, origin } = normalizeRemote(repository.remoteUrl);
      await createPlan({
        id: planId,
        title,
        slug,
        canonicalRemote,
        repositoryOrigin: origin,
        repositoryName: repository.name,
        branch: thread.branch,
        baseCommit: '',
      });
      if (thread.worktreePath) {
        try {
          await bindPlanWorktree(planId, {
            planId,
            repositoryId,
            worktreePath: thread.worktreePath,
            slug,
            threadId: thread.id,
          });
        } catch (error) {
          // The durable device-local binding failed. Planning is a workspace
          // surface that must still open, so fall back to an in-memory,
          // repository-scoped binding. This is a deliberate degradation: the
          // plan is no longer durably tied to the thread until it rebinds, so
          // record why with a non-sensitive reason code for diagnosis.
          console.warn(
            `[plan] durable worktree binding failed for ${planId}; using in-memory binding: ${errorMessage(error)}`,
          );
          bindPlanRepository(planId, {
            planId,
            repositoryId,
            worktreePath: thread.worktreePath,
            slug,
            threadId: null,
          });
        }
      } else {
        bindPlanRepository(planId, {
          planId,
          repositoryId,
          worktreePath: repository.path,
          slug,
          threadId: null,
        });
      }
      // Planning is a workspace surface. Carry the repository's already-open
      // Plan tabs into a fresh planning worktree, or append to the active workspace.
      const currentThread = workspace.threads.find((item) => item.id === activeThreadIdRef.current);
      const carriedPlans = currentThread?.repositoryId === repositoryId
        ? workspaceTabsRef.current.tabs.filter((tab) => tab.kind === 'plan')
        : [];
      const base = targetThread
        ? (thread.id === activeThreadIdRef.current
            ? workspaceTabsRef.current
            : workspaceTabsByThreadRef.current[thread.id] ?? emptyWorkspaceTabs())
        : { tabs: carriedPlans, activeId: carriedPlans.at(-1)?.id ?? '' };
      const tabs = openPlanTab(base, { planId, title });
      workspaceTabsByThreadRef.current[thread.id] = tabs;
      if (thread.id === activeThreadIdRef.current) {
        setWorkspaceTabs(tabs);
        setRouteDirect('live');
      } else {
        openThreadWorkspace(thread.id);
      }
      setWorkspaceRailVisibility((current) => ({ ...current, filesPanelOpen: true }));
    } catch (error) {
      if (!(error instanceof Error && error.name === 'cancelled')) {
        setRepositoryFlowError(errorMessage(error));
      }
    } finally {
      setRepositoryFlowBusy(false);
    }
  };

  /** Open a cloud plan in a repository workspace, reusing its local binding. */
  const openPlanInWorkspace = async (planId: string): Promise<boolean> => {
    const currentTab = workspaceTabsRef.current.tabs.find(
      (candidate) => candidate.id === workspaceTabsRef.current.activeId,
    );
    if (currentTab?.kind === 'plan' && currentTab.planId !== planId && !(await confirmLeave())) {
      return false;
    }
    const plan = plans.find((candidate) => candidate.id === planId);
    if (!plan) return false;
    const repository = workspace.repositories.find((candidate) => planMatchesRepository(plan, candidate));
    if (!repository) {
      navigateNow(`archived-plan:${planId}`);
      return true;
    }

    const binding = getPlanBinding(planId);
    let thread = binding?.threadId
      ? workspace.threads.find((candidate) => candidate.id === binding.threadId) ?? null
      : null;
    if (!thread) {
      thread = latestRepositoryThread(workspace.threads, repository.id, activeThreadIdRef.current);
    }
    if (!thread) {
      thread = await runRepositoryOperation(await startCreateThreadWorktree(repository.id, ''));
      setWorkspace((current) => ({ ...current, threads: [thread!, ...current.threads] }));
    }
    if (
      !binding ||
      binding.threadId !== thread.id ||
      binding.worktreePath !== thread.worktreePath ||
      binding.repositoryId !== repository.id
    ) {
      await bindPlanWorktree(planId, {
        planId,
        repositoryId: repository.id,
        worktreePath: thread.worktreePath,
        slug: plan.slug,
        threadId: thread.id,
      });
    }

    const base = thread.id === activeThreadIdRef.current
      ? workspaceTabsRef.current
      : workspaceTabsByThreadRef.current[thread.id] ?? emptyWorkspaceTabs();
    const tabs = openPlanTab(base, { planId, title: plan.title });
    workspaceTabsByThreadRef.current[thread.id] = tabs;
    if (thread.id === activeThreadIdRef.current) {
      setWorkspaceTabs(tabs);
      setRouteDirect('live');
    } else {
      openThreadWorkspace(thread.id);
    }
    setWorkspaceRailVisibility((current) => ({ ...current, filesPanelOpen: true }));
    return true;
  };

  /**
   * Start the one explicitly requested implementation path for a confirmed
   * plan. Plan editing uses an opaque private scope; implementation uses a new
   * visible worktree and a normal durable coding session. The two must never be
   * rebound to one another.
   */
  const startPlanImplementation = async (request: PlanImplementationRequest): Promise<void> => {
    if (planImplementationStartingRef.current || repositoryFlowBusy) {
      throw new Error("Another workspace action is already in progress.");
    }
    if (!request.confirmedPlanRevisionId || !request.confirmedPlanBody.trim()) {
      throw new Error("Confirm this plan before running it.");
    }
    planImplementationStartingRef.current = true;
    setRepositoryFlowBusy(true);
    try {
      try {
        const admission = await admitPlanImplementation(request, {
          resolveExistingWorktree: async (planId): Promise<Thread | null | "unavailable"> => {
            // An archive can stop between durable states. Clear only an unusable
            // row before lookup; the store refuses to detach an active workspace.
            await execReleaseUnusablePlanImplementationWorktree(planId);
            const saved = await execGetPlanImplementationWorktree(planId);
            if (!saved) return null;
            const visible = workspace.threads.find((thread) => thread.id === saved.threadId);
            if (visible) return visible;
            // The saved association is durable while React's workspace cache is
            // not. Re-read the native source before deciding a retry needs a new
            // worktree, so a reload can never create a duplicate checkout.
            const refreshed = await loadWorkspace();
            const recovered = refreshed.threads.find((thread) => thread.id === saved.threadId);
            if (!recovered) {
              return "unavailable";
            }
            setWorkspace(refreshed);
            return recovered;
          },
          createWorktree: async (): Promise<Thread> => {
            const matchingRepositories = workspace.repositories.filter(
              (repository) => planMatchesRepository(request.plan, repository),
            );
            if (matchingRepositories.length !== 1) {
              throw new Error("Open this plan's repository in Exec, then try again.");
            }
            const thread = await runRepositoryOperation(
              await startCreateThreadWorktree(matchingRepositories[0]!.id, request.plan.title),
            );
            setWorkspace((current) => ({ ...current, threads: [thread, ...current.threads] }));
            return thread;
          },
          hasActiveSession: async (thread): Promise<boolean> => {
            // The same current-Host-epoch lookup the workspace reads, so "an
            // agent is running here" cannot mean one thing to Run and another
            // to the strip above the transcript.
            const conversations = await readPlanConversations(thread.id);
            return conversations.some((conversation) => conversation.isLive);
          },
          claimWorktree: async (thread, planRevisionId): Promise<void> => {
            await execClaimPlanImplementationWorktree(
              request.plan.id,
              thread.id,
              planRevisionId,
            );
          },
          materializeSnapshot: async (thread, planRevisionId, body): Promise<void> => {
            await execMaterializePlanImplementationSnapshot(
              request.plan.id,
              request.plan.slug,
              planRevisionId,
              thread.worktreePath,
              body,
            );
          },
          prepareTaskDeclaration: async (thread): Promise<void> => {
            await execPrepareCurrentTask(request.plan.slug, thread.worktreePath);
          },
          createSession: async (thread) => {
            const ready = await createHarnessSession(thread.id, request.harnessId, request.modelId);
            harnessReadyByConversation.current[ready.binding.sessionId] = ready;
            return {
              id: ready.binding.sessionId,
              harnessId: ready.binding.harnessId,
              modelId: ready.binding.modelId,
            };
          },
          sendFirstRequest: async (session, prompt): Promise<void> => {
            await sendHarnessText(session.id, prompt);
          },
          closeSession: async (sessionId): Promise<void> => {
            delete harnessReadyByConversation.current[sessionId];
            await closeHarnessSession(sessionId);
          },
          openWorkspace: (thread, session, { fresh }): void => {
            // The admitted chat is a new tab beside the originating plan. Run
            // may change worktrees, but it must not replace the planning UI.
            let tabs = fresh
              ? emptyWorkspaceTabs()
              : workspaceTabsByThreadRef.current[thread.id] ?? emptyWorkspaceTabs();
            for (const planTab of workspaceTabsRef.current.tabs.filter((tab) => tab.kind === 'plan')) {
              tabs = openPlanTab(tabs, { planId: planTab.planId, title: planTab.title });
            }
            tabs = openPlanTab(tabs, { planId: request.plan.id, title: request.plan.title });
            workspaceTabsByThreadRef.current[thread.id] = tabs;
            openThreadWorkspace(thread.id, false, session);
          },
          nameWorkspaceChat: (sessionId, planTitle): void => {
            setWorkspaceTabs((current) => nameChatFromFirstMessage(current, sessionId, planTitle));
          },
          buildPrompt: buildPlanImplementationPrompt,
        });
        // The implementation session is already admitted. Base drift is useful
        // context, but a diagnostic failure must never turn a successful Run
        // into a false start failure.
        const drift = await execPlanBaseDrift(request.plan.id).catch(() => null);
        setPlanBaseDrift(drift ? { threadId: admission.thread.id, ...drift } : null);
      } catch (error) {
        if (error instanceof ImplementationWorkspaceUnavailableError) {
          throw new Error("The existing implementation workspace could not be recovered. Restore or archive it, then try again.");
        }
        if (error instanceof PlanImplementationAlreadyRunningError) {
          throw new Error("This plan already has an agent working on it. Open its workspace, or stop that agent first.");
        }
        throw error;
      }
    } finally {
      planImplementationStartingRef.current = false;
      setRepositoryFlowBusy(false);
      setPlanWorkWake((token) => token + 1);
    }
  };

  /** The repository plus starts a Home draft. Only the later Free flow or Plan
   * decision creates a worktree. */
  const startRepositoryWork = useCallback((repositoryId: string): void => {
    setHomeRepositoryId(repositoryId);
    setHomeWorkMode('plan');
    setHomeComposerFocusRequest((request) => request + 1);
    navigate('home');
  }, [navigate]);

  /**
   * Hand back a worktree an open surface is editing, before it is destroyed.
   *
   * Deleting a worktree is not a navigation. The files the surface writes to
   * vanish part way through the operation, so asking the gate and then leaving
   * the editor mounted for the closes and the delete leaves a window in which
   * typing is accepted into a path that is already gone. The gate is asked
   * first, and the surface is unmounted before the first destructive step
   * rather than after the last one.
   *
   * A surface editing into a worktree that survives is left alone: it has
   * nothing to lose here, and asking it would be a question about work that is
   * not at risk.
   */
  const releaseDoomedWorktrees = async (
    doomedThreadIds: ReadonlySet<string>,
  ): Promise<'refused' | 'unmounted' | 'unaffected'> => {
    // A document turn writes into one of these worktrees with its baseline held
    // only in this renderer. It is ended and the document put back before the
    // folder can go; a turn that cannot be settled refuses the removal outright,
    // because deleting the worktree would take both the agent's workspace and
    // the only copy of the person's pre-turn text with it.
    if (!(await documentAgentRef.current.settleForThreads(doomedThreadIds))) {
      setRepositoryFlowError(
        'An agent is still working in this workspace. Stop it and try again.',
      );
      return 'refused';
    }
    const activePlan = workspaceTabsRef.current.tabs.find(
      (tab) => tab.id === workspaceTabsRef.current.activeId && tab.kind === 'plan',
    );
    if (!activePlan || !activeThreadIdRef.current || !doomedThreadIds.has(activeThreadIdRef.current)) {
      return 'unaffected';
    }
    if (!(await confirmLeave())) return 'refused';
    setRouteDirect('home');
    return 'unmounted';
  };

  const removeThread = async (threadId: string): Promise<void> => {
    const thread = workspace.threads.find((item) => item.id === threadId);
    if (!thread || !window.confirm(`Archive "${thread.title}" and remove its active worktree folder?`)) return;
    const release = await releaseDoomedWorktrees(new Set([threadId]));
    if (release === 'refused') return;
    try {
      const threadTabs = (workspaceTabsByThreadRef.current[threadId] ?? (activeThreadId === threadId ? workspaceTabs : null))?.tabs ?? [];
      const sessionIds = new Set(threadTabs.flatMap((tab) => tab.kind === 'chat' && tab.sessionId ? [tab.sessionId] : []));
      for (const conversationId of sessionIds) void unbindVoiceConversation(conversationId);
      if (activeThreadId === threadId) void releaseVoiceInput();

      await closeTerminalThread(threadId);
      await runRepositoryOperation(await startArchiveThreadWorktree(threadId));
      const remaining = workspace.threads.filter((item) => item.id !== threadId);
      setWorkspace((current) => ({ ...current, threads: current.threads.filter((item) => item.id !== threadId) }));
      delete workspaceTabsByThreadRef.current[threadId];
      removeStoredWorkspaceTabs(threadId);
      const repositoryHasThreadsLeft = remaining.some((item) => item.repositoryId === thread.repositoryId);
      if (activeThreadId === threadId) setActiveThreadId(remaining[0]?.id ?? null);
      // A surface that was already unmounted above is on home; asking it again
      // would put a second question in front of a decision already made.
      if (!repositoryHasThreadsLeft && release === 'unaffected') navigate('home');
    } catch (error) {
      if (!(error instanceof Error && error.name === 'cancelled')) {
        setRepositoryFlowError(errorMessage(error));
      }
    }
  };

  const handleDeleteRepository = async (repositoryId: string): Promise<void> => {
    if (!workspace.repositories.some((item) => item.id === repositoryId)) return;
    const removedThreadIds = new Set(
      workspace.threads
        .filter((thread) => thread.repositoryId === repositoryId)
        .map((thread) => thread.id),
    );
    // Deleting the repository takes the worktree the open surface is editing
    // into, so that surface settles and is unmounted here - before the terminal
    // closes and the delete, not after them.
    if (await releaseDoomedWorktrees(removedThreadIds) === 'refused') return;
    try {
      for (const threadId of removedThreadIds) await closeTerminalThread(threadId);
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
      for (const threadId of removedThreadIds) {
        delete workspaceTabsByThreadRef.current[threadId];
        removeStoredWorkspaceTabs(threadId);
      }

      setWorkspace((current) => ({
        ...current,
        repositories: current.repositories.filter((item) => item.id !== repositoryId),
        threads: current.threads.filter((item) => item.repositoryId !== repositoryId),
      }));
      setActiveThreadId(null);
      setWorkspaceTabs(emptyWorkspaceTabs());
      setRouteDirect('home');
    } catch (error) {
      setRepositoryFlowError(errorMessage(error));
    }
  };

  const handleRepositoryAction = (action: RepositoryAction): void => {
    if (action === 'open') {
      void openLocalRepository();
      return;
    }
    setRepositoryAction(action);
  };

  const openTaskConversation = (conversationId: string): void => {
    withLeaveGuard(() => openTaskConversationNow(conversationId));
  };

  const openTaskConversationNow = (conversationId: string): void => {
    activeTaskConversationRef.current = conversationId;
    const currentThreadId = activeThreadIdRef.current;
    if (currentThreadId) {
      const pruned = pruneWorkspaceTabs(workspaceTabsRef.current, MAX_WORKSPACE_TABS);
      workspaceTabsByThreadRef.current[currentThreadId] = pruned;
      saveStoredWorkspaceTabs(currentThreadId, pruned);
    }
    setActiveTaskConversationId(conversationId);
    setActiveThreadId(null);
    setWorkspaceTabs(emptyWorkspaceTabs());
    setRouteDirect('live');
    void openHarnessConversation(conversationId).then((snapshot) => {
      setRestoredConversationSnapshots((current) => ({
        ...current,
        [snapshot.binding.id]: snapshot,
      }));
      if (activeTaskConversationRef.current === conversationId) {
        warmManagedConversationWhenIdle(snapshot.binding.id);
      }
    }).catch((error) => {
      if (activeTaskConversationRef.current === conversationId) setTaskWorkspaceError(errorMessage(error));
    });
  };

  const archiveTask = async (conversationId: string): Promise<void> => {
    const task = taskState.tasks.find((t) => t.conversationId === conversationId);
    if (!task || !window.confirm(`Archive "${task.title}"?`)) return;

    try {
      await archiveTaskConversation(conversationId);
      setTaskState((current) => ({
        ...current,
        tasks: current.tasks.filter((t) => t.conversationId !== conversationId),
      }));

      if (activeTaskConversationId === conversationId) {
        setActiveTaskConversationId(null);
        activeTaskConversationRef.current = null;
        navigate('home');
      }
    } catch (error) {
      setTaskWorkspaceError(errorMessage(error));
    }
  };

  const cadenceRoute = parseCadenceRoute(route);
  const loopsRoute = parseLoopsRoute(route);
  // Only the team view needs this; everything else about Loops is local and
  // works with no workspace and no network.
  const activeOrganizationId = useOrganization().active?.id ?? null;
  // The sentence Home carried into the Loop form belongs to that one visit. Left
  // in place, it would reappear in the next new Loop somebody started from the
  // Loops page, prefilled with something they wrote days ago.
  useEffect(() => {
    if (route !== 'loop-new' && loopDraft) setLoopDraft(null);
  }, [route, loopDraft]);
  const pageSpec = PAGES[route];
  // Resolve the active thread directly to its repository (no Repository entity).
  const activeThread = workspace.threads.find((t) => t.id === activeThreadId) ?? null;
  const activeRepository =
    workspace.repositories.find((repository) => repository.id === activeThread?.repositoryId) ?? null;
  const usageRequested = usageScope !== null || route === 'settings:usage';
  const requestedUsageLookbackDays = usageLookbackDays(usagePeriod);
  useEffect(() => {
    if (!usageRequested) return;
    let current = true;
    setUsageLoading(true);
    setUsageError(null);
    void getCodingHarnessUsageReport(null, requestedUsageLookbackDays)
      .then((report) => {
        if (current) {
          setUsageReport(report);
          setUsageError(null);
        }
      })
      .catch(() => {
        // This read-only report must not block the workspace, but a failed
        // initial read must never fall through to a zero-usage projection.
        if (current) setUsageError("Couldn't refresh usage. Try again.");
      })
      .finally(() => {
        if (current) setUsageLoading(false);
      });
    return () => { current = false; };
  }, [requestedUsageLookbackDays, usageRefresh, usageRequested]);

  // A selected period is a data contract, not just a label. Keep a previous
  // report out of view while the matching bounded scan is in flight.
  const usageReportForPeriod = usageReport?.lookbackDays === requestedUsageLookbackDays
    ? usageReport
    : null;
  const usageAwaitingCurrentPeriod = usageRequested && usageReportForPeriod === null;
  // A failed read blocks the surface only when nothing trustworthy is on screen
  // yet. Once a report for this period exists, a later failure is a stale-data
  // notice, never a silent fall-through to zero.
  const usageHasReport = usageReportForPeriod !== null;

  const globalUsageOverview = useMemo(() => {
    const overview = usageReportForPeriod
      ? usageOverviewFromReport(usageReportForPeriod, usagePeriod, ALL_PROJECT_USAGE_SCOPE)
      : emptyUsageOverview(usagePeriod);
    if (usageAwaitingCurrentPeriod) return { ...overview, updatedLabel: 'Loading local usage…' };
    return usageLoading ? { ...overview, updatedLabel: 'Refreshing local usage…' } : overview;
  }, [usageAwaitingCurrentPeriod, usageLoading, usagePeriod, usageReportForPeriod]);
  const modalUsageOverview = useMemo(
    () => usageScope && usageReportForPeriod
      ? usageOverviewFromReport(usageReportForPeriod, usagePeriod, usageScope)
      : emptyUsageOverview(usagePeriod),
    [usagePeriod, usageReportForPeriod, usageScope],
  );
  const refreshUsage = useCallback((): void => {
    setUsageRefresh((value) => value + 1);
  }, []);
  const openUsage = useCallback((scope: UsageScope): void => {
    setUsageScope(scope);
    refreshUsage();
  }, [refreshUsage]);
  const openUsageProject = useCallback((projectId: string): void => {
    const project = usageReportForPeriod?.repositories.find((repository) => repository.repositoryId === projectId);
    if (!project) return;
    openUsage({ kind: 'project', projectId, projectName: project.repositoryName });
  }, [openUsage, usageReportForPeriod]);
  // An empty active id is deliberate: it means the empty workspace is showing,
  // so it must not fall back to the first tab.
  const hasActiveWorkspaceTab = workspaceTabs.activeId !== '';
  const activeWorkspaceTab = !hasActiveWorkspaceTab
    ? null
    : workspaceTabs.tabs.find((tab) => tab.id === workspaceTabs.activeId) ?? workspaceTabs.tabs[0] ?? null;
  const activePlanId = activeWorkspaceTab?.kind === 'plan' ? activeWorkspaceTab.planId : null;
  const splitWorkspaceTab = workspaceSplit
    ? workspaceTabs.tabs.find((tab) => tab.id === workspaceSplit.tabId) ?? null
    : null;
  const primaryWorkspaceTabs = splitWorkspaceTab
    ? workspaceTabs.tabs.filter((tab) => tab.id !== splitWorkspaceTab.id)
    : workspaceTabs.tabs;
  const primaryWorkspaceTab = !hasActiveWorkspaceTab
    ? null
    : primaryWorkspaceTabs.find((tab) => tab.id === workspaceTabs.activeId) ?? primaryWorkspaceTabs[0] ?? null;
  const hasWorkspaceSplit = splitWorkspaceTab !== null && primaryWorkspaceTab !== null;
  const physicalLeftWorkspaceTab = workspaceSplit?.side === 'left'
    ? splitWorkspaceTab
    : primaryWorkspaceTab;
  const workspaceSplitDefaultRatio = physicalLeftWorkspaceTab
    ? workspaceSplitLayoutFor(physicalLeftWorkspaceTab).defaultLeftRatio
    : 0.5;
  const workspaceSplitBounds = getWorkspaceSplitBounds(workspaceSplitContainerWidth);
  const effectiveWorkspaceSplitLeftWidth = workspaceSplitContainerWidth > 0
    ? workspaceSplitLeftWidthForRatio(
      workspaceSplitContainerWidth,
      workspaceSplitLeftRatio ?? workspaceSplitDefaultRatio,
      workspaceSplitBounds,
    )
    : null;

  // Measure the actual center workspace, not the window. The split can gain
  // or lose room when existing outer panels change independently.
  useLayoutEffect(() => {
    const container = workspaceSplitContainerRef.current;
    if (!hasWorkspaceSplit || !container) {
      setWorkspaceSplitContainerWidth(0);
      setWorkspaceSplitLeftRatio(null);
      return;
    }

    const synchronize = (): void => {
      const containerWidth = container.clientWidth;
      setWorkspaceSplitContainerWidth((current) => current === containerWidth ? current : containerWidth);
    };

    synchronize();
    const observer = new ResizeObserver(synchronize);
    observer.observe(container);
    return () => observer.disconnect();
  }, [hasWorkspaceSplit]);

  const requestWorkspaceSplitResize = useCallback((requested: number): void => {
    const containerWidth = workspaceSplitContainerRef.current?.clientWidth
      ?? workspaceSplitContainerWidth;
    const bounds = getWorkspaceSplitBounds(containerWidth);
    const width = clampWorkspaceSplitLeftWidth(requested, bounds);
    setWorkspaceSplitLeftRatio(workspaceSplitRatioForLeftWidth(containerWidth, width, bounds));
  }, [workspaceSplitContainerWidth]);

  useEffect(() => {
    if (workspaceSplit && (!splitWorkspaceTab || primaryWorkspaceTabs.length === 0)) setWorkspaceSplit(null);
  }, [primaryWorkspaceTabs.length, splitWorkspaceTab, workspaceSplit]);

  // Split entry opens the left rail. This also reconciles an already-open
  // split after a live refresh without exposing both rails.
  useEffect(() => {
    if (!hasWorkspaceSplit) return;
    setWorkspaceRailVisibility((current) => current.sidebarOpen && current.filesPanelOpen
      ? { sidebarOpen: true, filesPanelOpen: false }
      : current);
  }, [hasWorkspaceSplit]);

  /** Every document that can be chosen as a destination, in tab order. */
  const openWorkspaceDocuments = openPromptDocuments(workspaceTabs.tabs, activeThread?.id ?? null);
  /**
   * What the centre is rendering, in pane order.
   *
   * A chosen document must be one of these, which is why choosing one that is
   * not reveals it first. Derived from the panes rather than from the tab strip
   * because a tab moved into the split pane is never the active tab.
   */
  const centreWorkspaceTabs = hasWorkspaceSplit
    ? workspaceSplit?.side === 'left'
      ? [splitWorkspaceTab, primaryWorkspaceTab]
      : [primaryWorkspaceTab, splitWorkspaceTab]
    : activeWorkspaceTab ? [activeWorkspaceTab] : [];
  const visibleWorkspaceDocuments = visiblePromptDocuments(centreWorkspaceTabs);
  const composerFocusCandidate = activeWorkspaceTab?.kind !== 'terminal'
    ? activeWorkspaceTab
    : centreWorkspaceTabs.find((tab) => tab?.kind !== 'terminal') ?? null;
  /**
   * The document the prompt box edits, or null when it messages a conversation.
   *
   * With nothing chosen this follows the last tab activated, which is always one
   * of the tabs the centre is rendering - in the split pane too, since
   * activating a tab that lives there makes it the active tab.
   */
  const promptDocument = resolvePromptDocument({
    pinnedTabId: pinnedPromptDocumentId,
    documents: visibleWorkspaceDocuments,
    focusedTab: composerFocusCandidate,
  });
  const composerOwnerTab = resolveWorkspaceComposerOwner(
    centreWorkspaceTabs,
    activeWorkspaceTab,
    promptDocument,
  );
  const { items: terminalAgentCatalog } = useTerminalAgentCatalog();
  /**
   * The Terminal agents a prompt box may be aimed at.
   *
   * Only agents that can be started right now: offering anything else would put
   * a destination in the selector that fails the moment it is used. A worktree
   * is not required to choose one - Home creates its own - so this is not
   * scoped to the active thread.
   */
  const promptTerminalAgents = useMemo<TerminalPromptAgent[]>(
    () => launchableTerminalAgents(terminalAgentCatalog)
      .map((agent) => ({
        id: agent.id,
        name: agent.displayName,
        icon: agent.icon,
        acceptsLaunchPrompt: agent.acceptsLaunchPrompt,
      })),
    [terminalAgentCatalog],
  );
  const composerDockInsets = activeTaskConversationId || !activeThread
    ? { left: 0, right: 0 }
    : activeWorkspaceTab === null
      ? { left: 0, right: 0 }
    : workspaceComposerDockInsets(
      composerOwnerTab?.id ?? null,
      hasWorkspaceSplit ? physicalLeftWorkspaceTab?.id ?? null : null,
      workspaceSplitContainerWidth,
      hasWorkspaceSplit ? effectiveWorkspaceSplitLeftWidth : null,
    );
  /* The one composer remains mounted so focusing a terminal cannot discard a
   * draft. It measures only while it has an eligible owner. */
  const { composerDockRef, composerClearance } = useComposerClearance(
    isLive && composerDockInsets !== null,
  );
  const activeFilePath =
    activeWorkspaceTab?.kind === 'edit' || activeWorkspaceTab?.kind === 'diff' || activeWorkspaceTab?.kind === 'markdown'
      ? activeWorkspaceTab.path ?? undefined
      : undefined;
  // Where this worktree's messages can go. Durable, so the destination picker
  // does not appear and disappear with the tab strip.
  const hasMultipleConversationTargets = useMultipleConversationTargets({
    threadId: activeThread?.id ?? null,
    refreshToken: conversationsVersion,
    openChatTabs: workspaceTabs.tabs.filter(
      (tab) => tab.kind === 'chat' && tab.threadId === activeThread?.id,
    ).length,
    hasUnsentDraft: composerOwnerTab?.kind === 'chat' && !composerOwnerTab.sessionId,
  });

  const activeTask = activeTaskConversationId
    ? taskState.tasks.find((task) => task.conversationId === activeTaskConversationId) ?? null
    : null;
  const activeTaskSnapshot = activeTaskConversationId
    ? restoredConversationSnapshots[activeTaskConversationId]
    : undefined;
  const activeTaskReady = activeTaskConversationId
    ? harnessReadyByConversation.current[activeTaskConversationId]
    : undefined;

  // Durable conversation metadata moved whenever a conversation changed
  // lifecycle state: its activity, and often its derived title, are new. The
  // list refreshes from page one and merges by id rather than re-sorting
  // renderer copies of rows it may not have loaded.
  useEffect(() => {
    setConversationsVersion((version) => version + 1);
  }, [harnessConversationStates]);

  // Liveness and agent identity come from current Host-epoch sessions inside
  // the hook, not from open tabs. Dismissing a chat tab detaches a view and
  // explicitly does not end its session, so a tab-derived answer would report a
  // running agent as stopped the moment someone tidied their workspace.
  //
  // Not gated on the live route: the Plan Canvas is a different destination
  // asking the same question, and it must get the same answer.
  const planWorkContext = usePlanWorkContext({
    threadId: activeThreadId,
    wakeToken: planWorkWake,
  });

  const [dismissedPlanWorkStripIds, setDismissedPlanWorkStripIds] = useState<Set<string>>(() => {
    try {
      const raw = window.localStorage.getItem('exec:dismissed_plan_strips');
      return raw ? new Set(JSON.parse(raw)) : new Set();
    } catch {
      return new Set();
    }
  });

  const dismissPlanWorkStrip = useCallback((planId: string) => {
    setDismissedPlanWorkStripIds((prev) => {
      const next = new Set(prev);
      next.add(planId);
      try {
        window.localStorage.setItem('exec:dismissed_plan_strips', JSON.stringify([...next]));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
  }, []);

  /**
   * Reattach one saved conversation exactly once at a time.
   *
   * The chat view may begin restoring immediately after it paints while the
   * person sends their next message. Sharing this operation prevents two
   * overlapping ACP resumes from racing the connection that message needs.
   */
  const resumeManagedConversation = (conversationId: string): Promise<Awaited<ReturnType<typeof createHarnessSession>>> => {
    const pending = pendingHarnessResumeByConversation.current[conversationId];
    if (pending) return pending;

    setConversationResumeStates((current) => ({ ...current, [conversationId]: 'resuming' }));
    let resume: Promise<Awaited<ReturnType<typeof createHarnessSession>>>;
    resume = Promise.resolve()
      .then(() => resumeHarnessSession(conversationId))
      .then((ready) => {
        harnessReadyByConversation.current[conversationId] = ready;
        setConversationResumeStates((current) => {
          const next = { ...current };
          delete next[conversationId];
          return next;
        });
        return ready;
      })
      .catch((error: unknown) => {
        delete harnessReadyByConversation.current[conversationId];
        setConversationResumeStates((current) => ({ ...current, [conversationId]: 'failed' }));
        throw error;
      })
      .finally(() => {
        if (pendingHarnessResumeByConversation.current[conversationId] === resume) {
          delete pendingHarnessResumeByConversation.current[conversationId];
        }
      });
    pendingHarnessResumeByConversation.current[conversationId] = resume;
    return resume;
  };

  /** Warm only the active or most recently opened saved conversation, at most
   * once per renderer lifetime and never before its durable history is on
   * screen.
   *
   * The paint fence keeps saved history ahead of preparation. `requestIdleCallback`
   * keeps process startup out of the interaction path, with a short timer
   * fallback for WebViews that do not provide it. The candidate is read when
   * the callback runs, so rapid navigation still results in one warm-up.
   */
  const warmManagedConversationWhenIdle = (conversationId: string): void => {
    pendingManagedWarmConversationId.current = conversationId;
    if (cancelPendingManagedWarm.current) return;

    const warm = (): void => {
      cancelPendingManagedWarm.current = null;
      const candidate = pendingManagedWarmConversationId.current;
      pendingManagedWarmConversationId.current = null;
      if (!candidate
        || resumedConversationIds.current.has(candidate)
        || harnessReadyByConversation.current[candidate]) return;

      resumedConversationIds.current.add(candidate);
      void resumeManagedConversation(candidate).catch(() => undefined);
    };

    const cancelPaint = afterNextPaint(() => {
      const idleWindow = window as typeof window & {
        requestIdleCallback?: (work: () => void, options: { timeout: number }) => number;
        cancelIdleCallback?: (id: number) => void;
      };
      if (idleWindow.requestIdleCallback) {
        const idleId = idleWindow.requestIdleCallback(warm, { timeout: 1_000 });
        cancelPendingManagedWarm.current = () => idleWindow.cancelIdleCallback?.(idleId);
        return;
      }
      const timeoutId = window.setTimeout(warm, 250);
      cancelPendingManagedWarm.current = () => window.clearTimeout(timeoutId);
    });
    cancelPendingManagedWarm.current = cancelPaint;
  };

  useEffect(() => () => {
    cancelPendingManagedWarm.current?.();
    cancelPendingManagedWarm.current = null;
    pendingManagedWarmConversationId.current = null;
  }, []);

  // Restore the durable pointer, not a timestamp-sorted approximation. The
  // local snapshot paints before a best-effort native resume, so a slow or
  // failed process never hides durable history. Saved conversations stay in the
  // Conversations list until the person opens one: entering a worktree must not
  // mount a tab per conversation. The temporary New chat tab remains available
  // as a deliberate new chat.
  useEffect(() => {
    if (!activeThread) return;
    let cancelled = false;
    void restoreHarnessConversation(activeThread.id).then((snapshot) => {
      if (cancelled || !snapshot) return;
      const conversation = snapshot.binding;
      setRestoredConversationSnapshots((current) => ({ ...current, [conversation.id]: snapshot }));
      setWorkspaceTabs((current) => openStoredChatTab(current, conversation, { activate: !current.activeId }));
      warmManagedConversationWhenIdle(conversation.id);
    }).catch(() => setRepositoryFlowError('Conversation history could not be loaded. Try again.'));
    return () => { cancelled = true; };
  }, [activeThread?.id]);

  // A thread owns its chat tabs. Selecting another rail thread reuses its most
  // recent tab or creates an idle one; it never retargets an existing session's cwd.
  useEffect(() => {
    if (!activeThread || activeWorkspaceTab?.kind !== 'chat') return;
    if (activeWorkspaceTab.threadId === null) {
      setWorkspaceTabs((current) => bindChatThread(current, activeWorkspaceTab.id, activeThread.id));
      return;
    }
    if (activeWorkspaceTab.threadId === activeThread.id) return;
    setWorkspaceTabs((current) => {
      const existing = [...current.tabs].reverse().find(
        (tab) => tab.kind === 'chat' && tab.threadId === activeThread.id,
      );
      // No conversation for this worktree yet: show its empty workspace, which
      // asks for the first message, rather than a pre-made blank chat tab.
      return existing ? activateTab(current, existing.id) : { ...current, activeId: '' };
    });
  }, [activeThread?.id, activeWorkspaceTab?.id, activeWorkspaceTab?.kind === 'chat' ? activeWorkspaceTab.threadId : null]);

  // Voice has no coding path of its own. The composer-owning chat binds input
  // only after that conversation already exists, so a final transcript can be
  // delivered to its selected harness.
  // A terminal beside it can take focus without stealing that ownership.
  useEffect(() => {
    if (!voiceInputEnabled) return;
    const sessionId = composerOwnerTab?.kind === 'chat' ? composerOwnerTab.sessionId : null;
    if (composerOwnerTab?.kind !== 'chat') return;
    if (!maySynchronizeConversation(health.core?.state, Boolean(sessionId), Boolean(activeThread))) return;
    setVoiceMode(false);
    let cancelled = false;
    void (async () => {
      try {
        await releaseVoiceInput();
        if (cancelled || composerOwnerTab.kind !== 'chat' || !composerOwnerTab.sessionId || !activeThread ||
            (composerOwnerTab.threadId !== null && composerOwnerTab.threadId !== activeThread.id)) return;
        await bindVoiceConversation(composerOwnerTab.sessionId);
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
  }, [activeThread?.id, composerOwnerTab?.id, conversationRetry, health.core?.state, refresh, voiceInputEnabled]);

  /**
   * Terminal processes live as long as their tab, not as long as their view.
   *
   * Only the active tab renders, so without this a background terminal agent
   * would be killed the moment somebody looked at another file. See
   * `useTerminalTabRetention`.
   */
  useTerminalTabRetention(
    useMemo(() => {
      const activeTerminals: RetainedTerminalTab[] = [];
      const seen = new Set<string>();

      for (const tab of workspaceTabs.tabs) {
        if (tab.kind === 'terminal') {
          const key = `${tab.threadId}:${tab.slotId}`;
          if (!seen.has(key)) {
            seen.add(key);
            activeTerminals.push({
              threadId: tab.threadId,
              slotId: tab.slotId,
              cwd: tab.cwd,
              launch: tab.launch,
            });
          }
        }
      }

      const backgroundTerminals: RetainedTerminalTab[] = [];
      for (const threadTabs of Object.values(workspaceTabsByThreadRef.current)) {
        for (const tab of threadTabs.tabs) {
          if (tab.kind === 'terminal') {
            const key = `${tab.threadId}:${tab.slotId}`;
            if (!seen.has(key)) {
              seen.add(key);
              backgroundTerminals.push({
                threadId: tab.threadId,
                slotId: tab.slotId,
                cwd: tab.cwd,
                launch: tab.launch,
              });
            }
          }
        }
      }

      // Active workspace terminals have absolute retention priority; background terminals
      // fill remaining slots up to the cap.
      const cappedActive = activeTerminals.slice(-MAX_RETAINED_TERMINALS);
      const remainingSlots = MAX_RETAINED_TERMINALS - cappedActive.length;
      const cappedBackground = remainingSlots > 0 ? backgroundTerminals.slice(-remainingSlots) : [];
      return [...cappedActive, ...cappedBackground];
    }, [workspaceTabs.tabs, activeThreadId]),
  );

  /** Show the empty workspace, which asks for the first message. A chat tab is
   * created by sending, so an unused tab is never left behind. */
  const createChat = (): void => {
    setWorkspaceTabs((current) => ({ ...current, activeId: '' }));
    setRouteDirect('live');
  };

  /** Start a terminal directly in the current worktree from the tab-strip menu. */
  const createTerminalTab = (): void => {
    if (!activeThread) return;
    setWorkspaceTabs((current) => openTerminalTab(current, {
      slotId: createTerminalSessionId(),
      title: 'Terminal',
      threadId: activeThread.id,
      cwd: activeThread.worktreePath,
    }));
    setRouteDirect('live');
  };

  /**
   * Open one Terminal agent as a center tab.
   *
   * The tab carries the agent's opaque id and a display snapshot. It never
   * carries a program or arguments: native resolves those at spawn time from
   * its own catalog, so nothing here can change what actually runs.
   */
  const createTerminalAgentTab = (agentId: string, agentName: string, icon: string): void => {
    if (!activeThread) return;
    setWorkspaceTabs((current) => openTerminalTab(current, {
      slotId: createTerminalSessionId(),
      title: nextTerminalAgentTitle(current, agentName),
      threadId: activeThread.id,
      cwd: activeThread.worktreePath,
      launch: { kind: 'agent', agentId, agentName, icon },
    }));
    setRouteDirect('live');
  };

  /**
   * The terminal this agent's prompts go to in a worktree, opened on the first
   * message rather than when the agent was chosen, and brought to the front.
   *
   * A second message reuses that terminal instead of opening another copy of
   * the same agent beside it. The slot is derived from the agent and worktree,
   * so two messages sent in one interaction cannot produce two terminals.
   */
  const openTerminalAgentTab = (
    thread: { id: string; worktreePath: string },
    agent: TerminalPromptAgent,
    // A first message the agent is started with, where its vendor documents an
    // interactive prompt form. Only ever set for a terminal being opened now.
    prompt?: string,
  ): TerminalAgentTabRef => {
    // Matched by worktree as well as agent, so a tab list belonging to another
    // worktree - which is what a just-created thread still sees - cannot match.
    const existing = findTerminalAgentTab(workspaceTabs.tabs, thread.id, agent.id);
    if (existing?.kind === 'terminal') {
      setWorkspaceTabs((current) => activateTab(current, existing.id));
      setRouteDirect('live');
      return { threadId: thread.id, slotId: existing.slotId };
    }
    const slotId = terminalPromptSlotId(thread.id, agent.id);
    setWorkspaceTabs((current) => openTerminalTab(current, {
      slotId,
      title: nextTerminalAgentTitle(current, agent.name),
      threadId: thread.id,
      cwd: thread.worktreePath,
      launch: { kind: 'agent', agentId: agent.id, agentName: agent.name, icon: agent.icon, prompt },
    }));
    setRouteDirect('live');
    return { threadId: thread.id, slotId };
  };

  /**
   * Deliver a prompt from a prompt box to a Terminal agent.
   *
   * Two deliveries, and the better one is used whenever it is available. An
   * agent whose vendor documents an interactive prompt form is *started with*
   * the message: the kernel hands it over, so there is no paint to wait for, no
   * keystroke to time, and no first-run screen that can swallow it. Everything
   * else is typed into the interface the agent is showing, which is the only
   * channel such a program has.
   *
   * A second message is always typed: the process is already running, and it is
   * not restarted to say something to it.
   *
   * Rejecting is the report: the composer keeps the draft and shows the reason,
   * exactly as it does for a chat send that fails.
   */
  const submitTerminalAgentPrompt = async (agent: TerminalPromptAgent, text: string): Promise<void> => {
    if (!activeThread) throw new Error('Open a Project before sending this to a terminal.');
    const running = findTerminalAgentTab(workspaceTabs.tabs, activeThread.id, agent.id);
    if (!running && agent.acceptsLaunchPrompt && launchPromptDeliverable(text)) {
      openTerminalAgentTab(activeThread, agent, text);
      return;
    }
    const target = openTerminalAgentTab(activeThread, agent);
    await sendTerminalPrompt(target.threadId, target.slotId, agent.name, text);
  };

  /** Deliver a prompt to the exact already-open Terminal agent tab selected. */
  const submitTerminalTabPrompt = async (
    terminal: PromptTerminalTabOption,
    text: string,
  ): Promise<void> => {
    await sendTerminalPrompt(terminal.threadId, terminal.slotId, terminal.agentName, text);
  };

  /** The single destination for every "manage agents" affordance. */
  const openAgentSettings = (): void => { navigate('settings:agents'); };

  /**
   * Reopen one Agent sessions row in its provider's native terminal UI.
   *
   * Feature: `planning/features/2026-09-07-filesystem-backed-agent-sessions.md`.
   *
   * Native code validates the provider session and returns an opaque ticket.
   * This function only creates the central terminal tab that redeems it. Agent
   * sessions never open an Exec chat, transcript-history, or Git surface.
   *
   * A failure is returned rather than thrown so the row that failed can say so
   * in place, without a rail-wide error or a dialog.
   */
  const resumeAgentSession = async (
    session: AgentSessionSummary,
    scopeRepositoryId?: string | null,
  ): Promise<AgentSessionReason | null> => {
    const repositoryId = (scopeRepositoryId && scopeRepositoryId.length > 0)
      ? scopeRepositoryId
      : activeRepository?.id;
    if (!repositoryId) return 'repository_unavailable';
    try {
      const outcome = await agentSessionResume(
        repositoryId,
        session.id,
        activeThreadIdRef.current,
      );
      // Native already resolved the original worktree to a repository thread.
      // Fall back to the active worktree only when the workspace list is stale
      // so a missing row never blocks a valid session resume.
      const thread = workspace.threads.find((item) => item.id === outcome.threadId)
        ?? (activeThread && activeThread.repositoryId === activeRepository?.id ? activeThread : null);
      if (!thread) return 'working_copy_unavailable';

      if (outcome.threadId === activeThreadIdRef.current) {
        const existing = workspaceTabs.tabs.find(
          (tab) => tab.kind === 'terminal'
            && tab.launch.kind === 'agent-session'
            && tab.launch.ticketId === outcome.ticketId,
        );
        if (existing) {
          setWorkspaceTabs((current) => activateTab(current, existing.id));
          setRouteDirect('live');
          return null;
        }
        setWorkspaceTabs((current) => openTerminalTab(current, {
          slotId: createTerminalSessionId(),
          title: nextTerminalAgentTitle(current, outcome.agentName),
          threadId: outcome.threadId,
          cwd: thread.worktreePath,
          launch: {
            kind: 'agent-session',
            ticketId: outcome.ticketId,
            agentName: outcome.agentName,
            icon: outcome.icon,
          },
        }));
        setRouteDirect('live');
        return null;
      }

      // Resumed session belongs to another thread or project: switch to that workspace thread.
      const base = workspaceTabsByThreadRef.current[thread.id]
        ?? loadStoredWorkspaceTabs(thread.id)
        ?? emptyWorkspaceTabs();
      const existing = base.tabs.find(
        (tab) => tab.kind === 'terminal'
          && tab.launch.kind === 'agent-session'
          && tab.launch.ticketId === outcome.ticketId,
      );
      workspaceTabsByThreadRef.current[thread.id] = existing
        ? activateTab(base, existing.id)
        : openTerminalTab(base, {
            slotId: createTerminalSessionId(),
            title: nextTerminalAgentTitle(base, outcome.agentName),
            threadId: thread.id,
            cwd: thread.worktreePath,
            launch: {
              kind: 'agent-session',
              ticketId: outcome.ticketId,
              agentName: outcome.agentName,
              icon: outcome.icon,
            },
          });
      openThreadWorkspace(thread.id);
      setRouteDirect('live');
      return null;
    } catch (error) {
      return agentSessionReasonOf(error);
    }
  };

  /**
   * Start a fresh session that continues a previous one.
   *
   * The source is never resumed, mutated, or marked. Native code composes the
   * handover and keeps it: what arrives here is a single-use ticket plus, for a
   * chat destination, the short line the visible timeline will show. The
   * handover text never exists in this layer.
   */
  const continueAgentSession = async (
    session: AgentSessionSummary,
    destinationAgentId: string,
    scopeRepositoryId?: string | null,
  ): Promise<AgentSessionReason | null> => {
    const repositoryId = (scopeRepositoryId && scopeRepositoryId.length > 0)
      ? scopeRepositoryId
      : activeRepository?.id;
    const thread = activeThread;
    if (!repositoryId || !thread) return 'repository_unavailable';
    try {
      const outcome = await agentSessionContinue(
        repositoryId,
        session.id,
        destinationAgentId,
        thread.id,
      );

      if (outcome.kind === 'terminal') {
        // Exactly the path the prompt box takes to a terminal agent: reuse the
        // terminal already running it in this worktree, or open one, then type.
        const target = openTerminalAgentTab(thread, {
          id: outcome.agentId,
          name: outcome.agentName,
          icon: outcome.icon,
        });
        await sendTerminalContinuation(
          target.threadId,
          target.slotId,
          outcome.agentName,
          outcome.ticketId,
        );
        return null;
      }

      const chat = createUntitledChat(thread.id);
      const ready = await createHarnessSession(thread.id, outcome.harnessId, null);
      harnessReadyByConversation.current[ready.binding.sessionId] = ready;
      setWorkspaceTabs((current) => bindHarnessChat(
        { tabs: [...current.tabs, chat], activeId: chat.id },
        chat.id,
        {
          id: ready.binding.sessionId,
          harnessId: ready.binding.harnessId,
          modelId: ready.binding.modelId,
        },
      ));
      setRouteDirect('live');
      // The empty text is deliberate: the ticket is what carries the message,
      // and native code refuses a ticket composed for a different agent.
      await sendHarnessText(ready.binding.sessionId, '', [], outcome.displayText, outcome.ticketId);
      setWorkspaceTabs((current) => nameChatFromFirstMessage(
        current,
        ready.binding.sessionId,
        outcome.displayText,
      ));
      return null;
    } catch (error) {
      return agentSessionReasonOf(error);
    }
  };

  /**
   * Start a new Markdown document. Nothing is written until it is saved.
   *
   * This used to create the file immediately, which meant every click of the
   * menu item - including the accidental ones, and the ones a person changed
   * their mind about - left an empty `untitled-N.md` in the repository for
   * somebody to notice and delete later.
   */
  const createMarkdownTab = (): void => {
    if (!activeThread) return;
    setWorkspaceTabs((current) => openDraftMarkdownTab(current, activeThread.id));
    setRouteDirect('live');
  };

  /** Open a blank Plan tab in the active workspace. */
  const createPlanTab = (): void => {
    if (!activeRepository || repositoryFlowBusy || planTabOpeningRef.current) return;
    // Latch synchronously: the confirmLeave await below opens a window in which
    // repositoryFlowBusy has not yet flipped, so a second click could otherwise
    // start a duplicate plan flow (and a duplicate worktree).
    planTabOpeningRef.current = true;
    const repository = activeRepository;
    const repositoryId = repository.id;
    // Reuse an existing empty, unnamed draft for this repository instead of
    // minting another one. A plan with no confirmed revision and the default
    // title has never received real intent, so a second "New plan" reopens that
    // draft rather than spamming the board with another Draft card. This caps
    // untitled drafts at one per repository per person - the accumulation is the
    // whole bug. Naming the plan or confirming it makes the draft ineligible, so
    // a genuinely new plan is never blocked. Opening it runs the same path as
    // clicking its card on the board, reusing its worktree binding.
    const reusableDraft = plans
      .filter(
        (plan) =>
          !plan.confirmedPlanRevisionId &&
          plan.title === UNTITLED_PLAN_TITLE &&
          plan.ownerUserId === currentUser?.id &&
          planMatchesRepository(plan, repository),
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
    if (reusableDraft) {
      void openPlanInWorkspace(reusableDraft.id)
        .catch((error: unknown) => setRepositoryFlowError(errorMessage(error)))
        .finally(() => {
          planTabOpeningRef.current = false;
        });
      return;
    }
    void confirmLeave()
      .then((mayLeave) => {
        if (!mayLeave) return undefined;
        return startPlanFlow(
          repositoryId,
          UNTITLED_PLAN_TITLE,
          latestRepositoryThread(workspace.threads, repositoryId, activeThreadIdRef.current),
        );
      })
      .finally(() => {
        planTabOpeningRef.current = false;
      });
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
  const openSavedConversation = async (
    item: { conversationId: string },
  ): Promise<boolean> => {
    if (!activeThread) return false;
    const threadId = activeThread.id;
    setRouteDirect('live');
    try {
      const snapshot = await openHarnessConversation(item.conversationId);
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
      warmManagedConversationWhenIdle(snapshot.binding.id);
      return true;
    } catch {
      // The conversation could not be opened at all, so no tab was created and
      // no durable pointer moved. Report it only while the person is still in
      // the worktree they clicked in.
      if (threadId === activeThreadIdRef.current) {
        setRepositoryFlowError('Conversation history could not be loaded. Try again.');
      }
      return false;
    }
  };

  /**
   * Open one conversation, switching worktree first when it is somewhere else.
   *
   * The sidebar Activity Card and its worker popover open a specific parent or
   * worker conversation, which may live in a worktree the person is not in. A
   * cross-worktree open cannot happen in one render - the thread has to become
   * active first - so the request is parked and completed by the effect below
   * once the worktree is live.
   */
  const openThreadConversation = useCallback(
    (threadId: string, conversationId: string): void => {
      if (activeThreadIdRef.current === threadId) {
        void openSavedConversation({ conversationId });
        return;
      }
      pendingWorkerConversationRef.current = { threadId, conversationId };
      navigate(`thread:${threadId}`);
    },
    [navigate],
  );

  useEffect(() => {
    const pending = pendingWorkerConversationRef.current;
    if (pending && pending.threadId === activeThreadId) {
      pendingWorkerConversationRef.current = null;
      void openSavedConversation({ conversationId: pending.conversationId });
    }
  }, [activeThreadId]);

  // Delegated worker tabs open in the background. A worker is an ordinary chat,
  // so its tab is opened down the same saved-conversation path, never activated,
  // and carries the durable worker id and role so its context strip can render.
  useEffect(() => {
    if (!activeThreadId) return;
    const run = orchestrationRunsByThread.get(activeThreadId);
    if (!run) return;
    let cancelled = false;
    const openMissing = async (): Promise<void> => {
      for (const worker of run.workers) {
        if (!worker.conversationId) continue;
        const already = workspaceTabsRef.current.tabs.some(
          (tab) => tab.kind === 'chat' && tab.sessionId === worker.conversationId,
        );
        if (already) continue;
        try {
          const snapshot = await openHarnessConversation(worker.conversationId);
          if (cancelled) return;
          setRestoredConversationSnapshots((current) => ({
            ...current,
            [snapshot.binding.id]: snapshot,
          }));
          setWorkspaceTabs((current) =>
            openStoredChatTab(
              current,
              {
                id: snapshot.binding.id,
                threadId: snapshot.binding.threadId,
                title: worker.title,
                harnessId: snapshot.binding.harnessId,
                selectedModelId: snapshot.binding.selectedModelId,
                delegation: { workerId: worker.id, roleName: worker.roleName },
              },
              { activate: false },
            ),
          );
          warmManagedConversationWhenIdle(snapshot.binding.id);
        } catch {
          // A worker tab that cannot open yet is retried on the next snapshot.
        }
      }
    };
    void openMissing();
    return () => {
      cancelled = true;
    };
  }, [orchestrationRunsByThread, activeThreadId]);

  /** Native-session recovery is explicit. The replacement keeps the selected
   * harness/model but never transfers old conversation text into it. */
  const startNewHarnessChat = (harnessId: string, selectedModelId: string | null): void => {
    if (!activeThread) return;
    setWorkspaceTabs((current) => addHarnessDraftChat(current, {
      threadId: activeThread.id,
      harnessId,
      selectedModelId,
    }));
    setRouteDirect('live');
  };

  /** Dismiss the requested views while preserving the underlying conversations. */
  const dismissWorkspaceTabs = (ids: readonly string[]): boolean => {
    const idSet = new Set(ids);
    const tabs = workspaceTabs.tabs.filter((tab) => idSet.has(tab.id));
    const dirty = tabs.filter(
      (tab) => (tab.kind === 'edit' || tab.kind === 'diff') && tab.dirty
        || tab.kind === 'markdown' && tab.content !== tab.savedContent,
    );
    if (dirty.length > 0) {
      const subject = dirty.length === 1 ? dirty[0]!.title : `${dirty.length} files`;
      if (!window.confirm(`Discard unsaved changes to ${subject}?`)) return false;
    }
    if (idSet.has(workspaceTabs.activeId)) void releaseVoiceInput();
    for (const tab of tabs) {
      if (tab.kind !== 'chat' || !tab.sessionId) continue;
      const dismissal = chatTabDismissal(tab);
      if (dismissal.unbindVoice) void unbindVoiceConversation(tab.sessionId);
    }
    return true;
  };

  /** Dismiss one tab. Chat dismissal detaches only the view and voice claim. */
  const closeWorkspaceTab = (id: string): void => {
    // A document an agent is writing cannot be dismissed: the turn has to be
    // stopped and the document put back first, and both need the tab to exist.
    // Closing is therefore a request to stop, and the second one closes it.
    if (documentAgent.state.run?.tabId === id) {
      documentAgent.stop();
      return;
    }
    const tab = workspaceTabsRef.current.tabs.find((candidate) => candidate.id === id);
    const close = (): void => {
      if (!dismissWorkspaceTabs([id])) return;
      setWorkspaceTabs((current) => closeTab(current, id));
    };
    if (tab?.kind === 'plan' && workspaceTabsRef.current.activeId === id) {
      void confirmLeave().then((mayLeave) => { if (mayLeave) close(); });
      return;
    }
    close();
  };

  /** A saved chat title belongs to its durable conversation, not just this tab. */
  const renameWorkspaceTab = (id: string, title: string): void => {
    const tab = workspaceTabs.tabs.find((item) => item.id === id);
    if (!tab || tab.title === title) return;

    setWorkspaceTabs((current) => renameTab(current, id, title));
    if (tab.kind !== 'chat' || !tab.sessionId) return;

    void renameHarnessConversation(tab.sessionId, title)
      .then(() => setConversationsVersion((version) => version + 1))
      .catch(() => {
        // Do not leave a local title that did not commit to the conversation
        // store. The exact native failure is deliberately not rendered here.
        setWorkspaceTabs((current) => {
          const currentTab = current.tabs.find((item) => item.id === id);
          return currentTab?.title === title ? renameTab(current, id, tab.title) : current;
        });
        setRepositoryFlowError("The conversation title couldn't be saved. Try again.");
      });
  };

  const moveWorkspaceTabToSplit = (id: string, side: WorkspaceSplit['side']): void => {
    const movingTab = workspaceTabsRef.current.tabs.find((tab) => tab.id === id);
    if (!movingTab || movingTab.kind === 'plan') return;
    // Generate the replacement outside the React state updater. Updaters must
    // remain pure because Strict Mode can invoke them more than once.
    const replacement = workspaceTabsRef.current.tabs.length === 1
      ? createUntitledChat(activeThreadId)
      : null;
    setWorkspaceTabs((current) => {
      // A moved only tab leaves behind a fresh workspace, rather than an empty
      // half with no way back to a normal tab strip.
      const withPrimary = replacement && current.tabs.length === 1 && current.tabs[0]?.id === id
        ? { tabs: [...current.tabs, replacement], activeId: replacement.id }
        : current;
      if (withPrimary.activeId !== id) return withPrimary;
      const fallback = withPrimary.tabs.find((tab) => tab.id !== id);
      return fallback ? activateTab(withPrimary, fallback.id) : withPrimary;
    });
    setWorkspaceSplit({ tabId: id, side });
    // Split mode starts with the navigation available and the files rail out
    // of the way. The toolbar can still switch between either rail afterward.
    setWorkspaceRailVisibility({
      sidebarOpen: true,
      filesPanelOpen: false,
    });
  };

  /** Open/deduplicate a file tab from the right tree, then hydrate it through
   * the worktree-scoped Rust reader.
   *
   * `split` places the file's tab in the split pane on that side, the same
   * placement the tab strip's own split actions perform. The request is held by
   * path rather than tab id because the tab does not exist yet on the create
   * path - Markdown waits on metadata first - and path is already the key the
   * file tab updates below address. */
  const openWorkspaceFile = (file: FileNode, options: { split?: WorkspaceSplit['side'] } = {}): void => {
    // Always assign, so an earlier request that never produced a tab cannot
    // capture the tab of a later plain open.
    setPendingWorkspaceSplitFile(options.split ? { path: file.path, side: options.split } : null);
    const existing = workspaceTabs.tabs.find(
      (tab) => (tab.kind === 'edit' || tab.kind === 'markdown') && tab.path === file.path,
    );
    if (existing) {
      setWorkspaceTabs((current) => activateTab(current, existing.id));
      setRouteDirect('live');
      return;
    }
    const isMarkdown = /\.md$/i.test(file.name);
    if (isMarkdown) {
      const threadId = activeThread?.id;
      if (!threadId) {
        setPendingWorkspaceSplitFile(null);
        return;
      }
      setRouteDirect('live');
      void getFileMetadata(file.path)
        .then(async (metadata) => {
          if (metadata.mode !== 'editable') {
            setWorkspaceTabs((current) => openEditTab(current, file));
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
          if (threadId !== activeThreadIdRef.current) return;
          setWorkspaceTabs((current) => openMarkdownTab(current, {
            path: file.path,
            threadId,
            name: file.name,
            content: loaded.content,
            metadata,
          }));
        })
        .catch((error: unknown) => {
          setPendingWorkspaceSplitFile(null);
          setRepositoryFlowError(errorMessage(error));
        });
      return;
    }
    setWorkspaceTabs((current) => openEditTab(current, file));
    setRouteDirect('live');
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

  // Settle a Files-rail split request once its tab exists. Deliberately keyed
  // on the tab set rather than chained onto the open call: the create path is
  // asynchronous, and the move has to read the tab set that already contains
  // the new tab so the pane it vacates keeps a real active tab.
  useEffect(() => {
    if (!pendingWorkspaceSplitFile) return;
    const tab = workspaceTabs.tabs.find(
      (item) => (item.kind === 'edit' || item.kind === 'markdown')
        && item.path === pendingWorkspaceSplitFile.path,
    );
    if (!tab) return;
    setPendingWorkspaceSplitFile(null);
    moveWorkspaceTabToSplit(tab.id, pendingWorkspaceSplitFile.side);
  }, [pendingWorkspaceSplitFile, workspaceTabs]);

  const openWorkspaceDiff = (change: ChangeEntry, basis: 'head' | 'base' = 'head'): void => {
    if (!activeThread) return;
    const path = `${activeThread.worktreePath}/${change.path}`;
    const name = change.path.split('/').at(-1) ?? change.path;
    setWorkspaceTabs((current) => openDiffTab(current, {
      name, path, relPath: change.path, worktreePath: activeThread.worktreePath,
    }));
    setRouteDirect('live');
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

  // Lazily hydrate content for active edit, markdown, or diff tabs restored from persistent storage.
  useEffect(() => {
    const active = workspaceTabs.tabs.find((tab) => tab.id === workspaceTabs.activeId);
    if (!active) return;
    if (active.kind === 'edit' && active.content === null && !active.error) {
      const filePath = active.path;
      let cancelled = false;
      void getFileMetadata(filePath)
        .then(async (metadata) => {
          if (cancelled) return;
          if (metadata.mode !== 'editable') {
            setWorkspaceTabs((current) => updateEditTab(current, filePath, {
              metadata,
              language: metadata.language,
              readOnly: true,
              dirty: false,
              error: null,
            }));
            return;
          }
          const loaded = await readWorkspaceFile(filePath);
          if (cancelled) return;
          setWorkspaceTabs((current) => updateEditTab(current, filePath, {
            content: loaded.content,
            savedContent: loaded.content,
            language: loaded.language,
            readOnly: false,
            metadata,
            dirty: false,
            error: null,
          }));
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          setWorkspaceTabs((current) => updateEditTab(current, filePath, {
            error: errorMessage(error),
          }));
        });
      return () => { cancelled = true; };
    }
    if (active.kind === 'markdown' && active.path && active.metadata === null) {
      const filePath = active.path;
      const tabId = active.id;
      let cancelled = false;
      void getFileMetadata(filePath)
        .then(async (metadata) => {
          if (cancelled) return;
          const loaded = await readWorkspaceFile(filePath);
          if (cancelled) return;
          setWorkspaceTabs((current) => updateMarkdownTab(current, tabId, {
            content: loaded.content,
            savedContent: loaded.content,
            metadata,
          }));
        })
        .catch((error: unknown) => {
          if (!cancelled) setRepositoryFlowError(errorMessage(error));
        });
      return () => { cancelled = true; };
    }
    if (active.kind === 'diff' && active.content === null && !active.error && activeThread) {
      const filePath = active.path;
      const relPath = active.relPath;
      let cancelled = false;
      const modified = readWorkspaceFile(filePath);
      const original = activeRepository
        ? getGitFileAtHead(activeThread.worktreePath, relPath)
        : Promise.resolve('');
      void Promise.all([original, modified])
        .then(([orig, loaded]) => {
          if (cancelled) return;
          setWorkspaceTabs((current) => updateDiffTab(current, filePath, {
            original: orig ?? '',
            content: loaded.content,
            savedContent: loaded.content,
            language: loaded.language,
            dirty: false,
            error: null,
          }));
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          setWorkspaceTabs((current) => updateDiffTab(current, filePath, {
            error: errorMessage(error),
          }));
        });
      return () => { cancelled = true; };
    }
  }, [workspaceTabs.activeId, workspaceTabs.tabs, activeThread, activeRepository]);

  /**
   * Attach one review finding and ask the agent to fix it.
   *
   * The finding travels as a chip, because an attachment is not a sentence, and
   * the short ask travels with it. The composer then sends the pair down its
   * own submit path, which is what keeps this action honest: it never picks an
   * agent or a model, so with no agent chosen the ask lands in the draft and
   * the person sends it.
   */
  const fixReviewFindingWithAI = useCallback((finding: ReviewFindingContext): void => {
    const item = finding.group
      ? reviewFindingGroupContext(finding.group)
      : reviewFindingContext(finding.comment);
    setComposerContext((current) => current.some((known) => known.id === item.id)
      ? current
      : [...current, item]);
    setVoiceMode(false);
    setComposerSubmitRequest((current) => ({
      id: (current?.id ?? 0) + 1,
      text: FIX_REVIEW_FINDING_PROMPT,
    }));
    setWorkspaceComposerFocusRequest((request) => request + 1);
  }, []);

  /**
   * Resolve and open the immutable source associated with a review finding.
   *
   * A native response is discarded if another click or a worktree switch won
   * the race. The center view receives fully hydrated snapshot text in one
   * state update, so it never briefly shows the live worktree under a review.
   */
  const openWorkspaceReviewFinding = useCallback(async (
    request: ReviewFindingOpenRequest,
  ): Promise<void> => {
    const requestId = reviewFindingRequestId.current + 1;
    reviewFindingRequestId.current = requestId;
    const view = await reviewWorkspaceFindingView(request.batchId, request.comment.id);
    if (requestId !== reviewFindingRequestId.current || request.threadId !== activeThreadIdRef.current) return;
    if (!activeThread || activeThread.id !== request.threadId) return;

    const finding: ReviewFindingContext = {
      comment: request.comment,
      group: request.group,
      reviewedTreeOid: request.reviewedTreeOid,
      currentTreeOid: view.currentTreeOid,
    };
    if (view.kind === 'diff') {
      const path = `${activeThread.worktreePath}/${view.change.path}`;
      const name = view.change.path.split('/').at(-1) ?? view.change.path;
      setWorkspaceTabs((current) => {
        const opened = openDiffTab(current, {
          name,
          path,
          relPath: view.change.path,
          worktreePath: activeThread.worktreePath,
          reviewFinding: finding,
        });
        const tab = opened.tabs.find(
          (item) => item.kind === 'diff'
            && (item.reviewFinding?.group?.id ?? item.reviewFinding?.comment.id) === request.group.id,
        );
        return tab && tab.kind === 'diff'
          ? updateDiffTabById(opened, tab.id, {
            original: view.original,
            content: view.modified,
            savedContent: view.modified,
            language: view.language,
            dirty: false,
            error: null,
            hasErrors: false,
            mode: 'diff',
            reviewFinding: finding,
          })
          : opened;
      });
    } else {
      setWorkspaceTabs((current) => openReviewFindingTab(current, {
        title: request.comment.path?.split('/').at(-1) ?? request.comment.title,
        finding,
      }));
    }
    setRouteDirect('live');
  }, [activeThread]);

  const openUnsavedWorkspaceChange = (change: UnsavedWorkspaceChange): void => {
    setWorkspaceTabs((current) => {
      const source = current.tabs.find((tab): tab is EditWorkspaceTab | DiffWorkspaceTab | MarkdownWorkspaceTab =>
        (tab.kind === 'edit' || tab.kind === 'diff' || tab.kind === 'markdown') && tab.id === change.tabId,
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
        language: source.kind === 'markdown' ? source.metadata?.language ?? 'markdown' : source.language,
        dirty: true,
        error: null,
        hasErrors: source.kind === 'markdown' ? false : source.hasErrors,
        mode: 'diff',
      });
    });
    setRouteDirect('live');
  };

  /** Final voice transcript events may be replayed while the audio boundary
   * reconnects. Keep a small in-memory idempotency window so one spoken task
   * produces at most one harness turn in this renderer lifetime. */
  const deliveredVoiceTranscriptIds = useRef(new Set<string>());

  /** Ensure the visible worktree has one real Harness Host conversation.
   * A renderer never supplies a worktree path: the Tauri command derives it
   * from this thread id and the signed-in user before it starts a harness. */
  const ensureHarnessSession = async (request: SessionTargetRequest) => {
    if (!activeThread) throw new Error('Choose an active worktree before starting a coding conversation.');
    let chat = composerOwnerTab?.kind === 'chat'
      ? composerOwnerTab
      : createUntitledChat(activeThread.id);
    if (chat.threadId !== activeThread.id) chat = { ...chat, threadId: activeThread.id };

    // The destination arrives with the send. Resolving it here from whichever
    // agent and model the composer held is what silently retargeted sends.
    const target = resolveSessionTarget(request, {
      conversationId: chat.sessionId,
      harnessId: chat.harnessId,
      selectedModelId: chat.selectedModelId,
    });

    if (target.kind === 'resume') {
      if (request.modelId && chat.selectedModelId !== request.modelId) {
        setWorkspaceTabs((current) => ({
          ...current,
          tabs: current.tabs.map((tab) =>
            tab.id === chat.id ? { ...tab, selectedModelId: request.modelId } : tab
          ),
        }));
      }
      const cached = harnessReadyByConversation.current[target.conversationId];
      if (cached) {
        if (request.modelId && cached.binding) {
          cached.binding.modelId = request.modelId;
        }
        return cached;
      }
      return resumeManagedConversation(target.conversationId);
    }

    // A bound conversation is immutable. Choosing another harness or a
    // new-session-only model starts a separate tab, never a silent rebind or
    // context transfer of the conversation the person was viewing.
    if (chat.sessionId) chat = createUntitledChat(activeThread.id);

    const ready = await createHarnessSession(activeThread.id, target.harnessId, target.modelId);
    harnessReadyByConversation.current[ready.binding.sessionId] = ready;
    const now = Date.now();
    setRestoredConversationSnapshots((current) => ({
      ...current,
      [ready.binding.sessionId]: {
        binding: {
          id: ready.binding.sessionId,
          threadId: activeThread.id,
          title: UNTITLED_CHAT_TITLE,
          harnessId: ready.binding.harnessId,
          nativeSessionId: ready.binding.nativeSessionId,
          selectedModelId: ready.binding.modelId,
          adapterVersion: ready.binding.adapterVersion,
          state: 'idle',
          lastSequence: 0,
          createdAt: now,
          updatedAt: now,
        },
        items: [],
        turns: [],
      },
    }));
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
  const submitHarnessText = async (
    text: string,
    pastedText: readonly { text: string }[],
    displayText: string,
    ready: Awaited<ReturnType<typeof ensureHarnessSession>>,
    effort: string | null = null,
  ): Promise<void> => {
    await sendHarnessText(ready.binding.sessionId, text, pastedText, displayText, undefined, effort);
    setConversationResumeStates((current) => {
      if (!current[ready.binding.sessionId]) return current;
      const next = { ...current };
      delete next[ready.binding.sessionId];
      return next;
    });
    // The first question names the chat, so the tab and window title stop
    // reading "New chat". Named after the send is accepted, never before.
    setWorkspaceTabs((current) => nameChatFromFirstMessage(current, ready.binding.sessionId, displayText));
  };

  const ensureTaskHarnessSession = async (
    scopeId: string | null,
    request: SessionTargetRequest,
    reuseActiveConversation: boolean,
  ): Promise<Awaited<ReturnType<typeof createHarnessSession>>> => {
    if (!scopeId) throw new Error('Tasks are still loading. Try again in a moment.');
    const target = resolveSessionTarget(request, {
      conversationId: reuseActiveConversation ? activeTaskConversationId : null,
      harnessId: activeTaskSnapshot?.binding.harnessId ?? activeTaskReady?.binding.harnessId ?? null,
      selectedModelId: activeTaskSnapshot?.binding.selectedModelId
        ?? activeTaskReady?.binding.modelId
        ?? null,
    });
    if (target.kind === 'resume') {
      const cached = harnessReadyByConversation.current[target.conversationId];
      if (cached) return cached;
      return resumeManagedConversation(target.conversationId);
    }
    const pending = taskPendingReadyRef.current;
    if (pending?.binding.threadId === scopeId
      && pending.binding.harnessId === target.harnessId
      && pending.binding.modelId === target.modelId) {
      return pending;
    }
    const ready = await createHarnessSession(scopeId, target.harnessId, target.modelId);
    harnessReadyByConversation.current[ready.binding.sessionId] = ready;
    taskPendingReadyRef.current = ready;
    return ready;
  };

  const submitTaskHarnessText = async (
    text: string,
    pastedText: readonly { text: string }[],
    _displayText: string,
    ready: Awaited<ReturnType<typeof createHarnessSession>>,
    effort: string | null = null,
  ): Promise<void> => {
    await sendHarnessText(ready.binding.sessionId, text, pastedText, _displayText, undefined, effort);
    if (taskPendingReadyRef.current?.binding.sessionId === ready.binding.sessionId) {
      taskPendingReadyRef.current = null;
    }
    activeTaskConversationRef.current = ready.binding.sessionId;
    setActiveTaskConversationId(ready.binding.sessionId);
    setActiveThreadId(null);
    setRouteDirect('live');
    try {
      const snapshot = await openHarnessConversation(ready.binding.sessionId);
      setRestoredConversationSnapshots((current) => ({
        ...current,
        [snapshot.binding.id]: snapshot,
      }));
    } catch (error) {
      setTaskWorkspaceError(errorMessage(error));
    }
    await refreshTasks();
  };

  const renderTaskComposer = (
    scopeId: string | null,
    layout: 'home' | 'docked',
    reuseActiveConversation: boolean,
    // Home's entry controls: the repository picker plus the two decisions Home
    // owns, the typed outcome and the agent it should run with.
    homeEntry?: {
      options: Array<{ id: string; name: string }>;
      selectedRepositoryId: string | null;
      focusRequest: number;
      onChange: (repositoryId: string | null) => void;
      onCapture: (
        text: string,
        workMode: HomeWorkMode,
        pastedText: readonly PromptPastedTextAttachment[],
        displayText: string,
      ) => void;
      workMode: HomeWorkMode;
      onWorkModeChange: (workMode: HomeWorkMode) => void;
      onAgentChange: (harnessId: string | null, modelId: string | null) => void;
      /** Terminal agents Home can start, empty until a repository is chosen. */
      terminalAgents: readonly TerminalPromptAgent[];
      onTerminalAgentChange: (agent: TerminalPromptAgent | null) => void;
    },
  ): React.JSX.Element => {
    const activeHarnessId = reuseActiveConversation
      ? activeTaskSnapshot?.binding.harnessId ?? activeTaskReady?.binding.harnessId ?? null
      : layout === 'home'
        ? homeAgent.harnessId
        : null;
    const activeModelId = reuseActiveConversation
      ? activeTaskSnapshot?.binding.selectedModelId ?? activeTaskReady?.binding.modelId ?? null
      : layout === 'home'
        ? homeAgent.modelId
        : null;
    // Repository-backed Home work does not need a Task scope because its Send
    // action only captures the outcome and opens the approach decision. A
    // standalone Task still must wait for its scope before it can create a
    // harness session.
    const capturesRepositoryWork = homeEntry?.selectedRepositoryId != null;
    return (
      <HarnessComposer
        layout={layout}
        placeholder="What would you like to do?"
        activeHarnessId={activeHarnessId}
        activeModelId={activeModelId}
        activeConversationId={reuseActiveConversation ? activeTaskConversationId : null}
        isWorking={reuseActiveConversation && !!activeTaskConversationId
          && ['working', 'creating'].includes(harnessConversationStates[activeTaskConversationId] ?? '')}
        isUnavailable={(!scopeId && !capturesRepositoryWork) || storageHealth === 'stalled' || (reuseActiveConversation && !!activeTaskConversationId
          && ((!activeTaskSnapshot && !activeTaskReady)
            || harnessConversationStates[activeTaskConversationId] === 'quarantined'))}
        onLoadModels={async (harnessId) => {
          if (!scopeId) throw new Error('Tasks are still loading. Try again in a moment.');
          return (await getHarnessModels(scopeId, harnessId)).models;
        }}
        onEnsureSession={(request) => ensureTaskHarnessSession(
          scopeId,
          request,
          reuseActiveConversation,
        )}
        onSubmitText={submitTaskHarnessText}
        onInvokeCommand={async (conversationId, commandId, commandSlash, argumentText) => {
          await invokeHarnessCommand(conversationId, commandId, commandSlash, argumentText);
          if (taskPendingReadyRef.current?.binding.sessionId === conversationId) {
            taskPendingReadyRef.current = null;
          }
          activeTaskConversationRef.current = conversationId;
          setActiveTaskConversationId(conversationId);
          setActiveThreadId(null);
          setRouteDirect('live');
          try {
            const snapshot = await openHarnessConversation(conversationId);
            setRestoredConversationSnapshots((current) => ({
              ...current,
              [snapshot.binding.id]: snapshot,
            }));
          } catch (error) {
            setTaskWorkspaceError(errorMessage(error));
          }
          await refreshTasks();
        }}
        onInterrupt={async (conversationId) => {
          await interruptHarnessSession(conversationId);
        }}
        repositoryOptions={homeEntry?.options}
        selectedRepositoryId={homeEntry?.selectedRepositoryId ?? null}
        focusRequest={homeEntry?.focusRequest}
        onRepositoryChange={homeEntry?.onChange}
        onCapture={homeEntry?.onCapture}
        homeWorkMode={homeEntry?.workMode}
        onHomeWorkModeChange={homeEntry?.onWorkModeChange}
        onSelectionChange={homeEntry?.onAgentChange}
        terminalAgents={homeEntry?.terminalAgents}
        onTerminalAgentChange={homeEntry?.onTerminalAgentChange}
        onOpenAgentSettings={() => navigate('settings:agents')}
      />
    );
  };

  const renderHomeComposer = (): React.JSX.Element => {
    const repositoryOptions = workspace.repositories.map((repository) => ({
      id: repository.id,
      name: repository.name,
    }));
    const selectedRepositoryId = repositoryOptions.some((repository) => repository.id === homeRepositoryId)
      ? homeRepositoryId
      : null;

    return renderTaskComposer(taskState.scopeId, 'home', false, {
      options: repositoryOptions,
      selectedRepositoryId,
      focusRequest: homeComposerFocusRequest,
      onChange: (repositoryId) => {
        // Choosing a Terminal agent has already answered how this work happens,
        // so choosing where it happens must not overwrite that answer with Plan
        // and silently drop the agent.
        if (repositoryId !== selectedRepositoryId && !homeTerminalAgent) setHomeWorkMode('plan');
        setHomeRepositoryId(repositoryId);
      },
      onAgentChange: handleHomeAgentChange,
      // Every agent a person has installed is offered here, whether or not a
      // repository has been chosen yet. Hiding half of them until an unrelated
      // control is set makes the selector look broken; a terminal does need a
      // worktree, so Home asks for the repository when the outcome is sent.
      terminalAgents: promptTerminalAgents,
      onTerminalAgentChange: handleHomeTerminalAgentChange,
      workMode: homeWorkMode,
      onWorkModeChange: setHomeWorkMode,
      // A selected repository starts the selected work mode directly. Without
      // a repository, HarnessComposer remains in normal task mode.
      onCapture: (text, workMode, pastedText, displayText) => {
        if (!selectedRepositoryId) return;
        // A Terminal agent is its own way of working: it takes the outcome as
        // its first message in a terminal, with no plan and no conversation.
        if (homeTerminalAgent) {
          void startTerminalAgentFlow(selectedRepositoryId, homeTerminalAgent, text);
          return;
        }
        if (workMode === 'loop') {
          // Loop mode starts nothing: it carries the objective into the Loop
          // form, where a person names it and decides when it should run.
          //
          // A Loop has no conversation and no attachment store, so pasted
          // text has nowhere else to go: it belongs in the objective, which
          // is the whole of what every Run is asked to do. Dropping it - which
          // is what happened before - lost part of what the person wrote.
          const composed = composeLoopObjective(text, pastedText);
          setLoopDraft({
            objective: composed.objective,
            projectId: selectedRepositoryId,
            notice: composed.droppedPastedText
              ? 'The pasted text was too long to include in a Loop objective, so only what you typed was carried over.'
              : undefined,
          });
          navigate('loop-new');
          return;
        }
        if (workMode === 'plan') {
          void startPlanFlow(selectedRepositoryId, displayText);
          return;
        }
        void startFreeFlow(
          selectedRepositoryId,
          text,
          homeAgent.harnessId ? { harnessId: homeAgent.harnessId, modelId: homeAgent.modelId } : null,
          pastedText,
          displayText,
        );
      },
    });
  };

  const submitVoiceHarnessText = async (request: SessionTargetRequest, text: string): Promise<void> => {
    const ready = await ensureHarnessSession(request);
    await submitHarnessText(text, [], text, ready);
  };

  // Voice carries task text only. Harness and model remain explicit workspace
  // controls, so no spoken phrase can change a coding agent or session.
  useCoreEvent('voice:transcript', ({ messageId, text }) => {
    if (!text.trim()) return;
    if (composerOwnerTab?.kind !== 'chat') return;
    if (!composerOwnerTab.harnessId) return;

    const delivered = deliveredVoiceTranscriptIds.current;
    if (delivered.has(messageId)) return;
    delivered.add(messageId);
    if (delivered.size > 256) {
      const oldest = delivered.values().next().value;
      if (oldest) delivered.delete(oldest);
    }

    // Speech continues the conversation on screen. It carries that conversation
    // by name, so a spoken sentence can never open a different one.
    void submitVoiceHarnessText(
      {
        conversationId: composerOwnerTab.sessionId,
        harnessId: composerOwnerTab.harnessId,
        modelId: composerOwnerTab.selectedModelId,
      },
      text,
    ).catch((reason) => {
      // The transcript remains durable in the voice history, but durable is not
      // visible: a spoken task that failed has to say so on the conversation it
      // was meant for, carrying its words so the retry sends what was said.
      setComposerSendFailure((current) => ({
        id: (current?.id ?? 0) + 1,
        message: errorMessage(reason, SEND_FAILURE_FALLBACK),
        text,
      }));
    });
  });

  const workspaceTitle = activeTaskConversationId
    ? activeTask?.title ?? 'Task'
    : activeWorkspaceTab?.title ?? activeRepository?.name ?? 'Exec';

  const isFileTab = (tab: WorkspaceTab | null | undefined): tab is EditWorkspaceTab | DiffWorkspaceTab | MarkdownWorkspaceTab =>
    tab?.kind === 'edit' || tab?.kind === 'diff' || tab?.kind === 'markdown';
  const activeFileTab = isLive
    ? isFileTab(activeWorkspaceTab)
      ? activeWorkspaceTab
      : isFileTab(splitWorkspaceTab)
        ? splitWorkspaceTab
        : null
    : null;
  const topBarFileName = activeFileTab?.title ?? null;

  useEffect(() => {
    document.title = topBarFileName ? `${topBarFileName} - Exec` : 'Exec';
  }, [topBarFileName]);

  const handleTitleBarMouseDown = useCallback((e: React.MouseEvent<HTMLElement>): void => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, input, select, textarea, [role="button"], [data-no-drag]')) {
      return;
    }
    if (e.detail === 2) {
      void toggleWindowMaximize();
    } else {
      void startWindowDragging();
    }
  }, []);

  const handleTitleBarDoubleClick = useCallback((e: React.MouseEvent<HTMLElement>): void => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, input, select, textarea, [role="button"], [data-no-drag]')) {
      return;
    }
    void toggleWindowMaximize();
  }, []);

  const showSidePanel = useCallback((side: 'left' | 'right', open: boolean): void => {
    setWorkspaceRailVisibility((current) => side === 'left'
      ? {
          sidebarOpen: open,
          filesPanelOpen: hasWorkspaceSplit && open ? false : current.filesPanelOpen,
        }
      : {
          sidebarOpen: hasWorkspaceSplit && open ? false : current.sidebarOpen,
          filesPanelOpen: open,
        });
  }, [hasWorkspaceSplit]);
  const showGitChanges = useCallback((): void => {
    showSidePanel('right', true);
    setGitChangesRequest((request) => request + 1);
  }, [showSidePanel]);
  const showGitReview = useCallback((): void => {
    showSidePanel('right', true);
    setReviewRequest((request) => request + 1);
  }, [showSidePanel]);
  const showRight = rightPanel && isLive && activeThread !== null;
  const unsavedWorkspaceChanges = getUnsavedWorkspaceChanges(workspaceTabs, activeThread?.worktreePath ?? null);
  /**
   * One queue per Markdown document, and every writer stands in it.
   *
   * A document has more than one writer - the person's save, the agent's flush
   * before a turn, a restore after one, and Revert - and they are started by
   * different components that cannot see each other's in-flight work. Ordering
   * them here is what makes "one writer at a time" true of the file rather than
   * true of one component.
   *
   * A failed write does not poison the queue: the next writer still runs, and
   * learns its own outcome from its own promise.
   */
  const markdownWriteQueues = useRef(new Map<string, Promise<unknown>>());
  const queueMarkdownWrite = useCallback(<T,>(tabId: string, write: () => Promise<T>): Promise<T> => {
    const queue = markdownWriteQueues.current;
    const previous = queue.get(tabId) ?? Promise.resolve();
    const admitted = previous.catch(() => undefined).then(write);
    // The queue holds a settled-either-way promise so one failure cannot stall
    // every later write, and drops the entry once nothing is behind it.
    const tail = admitted.catch(() => undefined).then(() => {
      if (queue.get(tabId) === tail) queue.delete(tabId);
    });
    queue.set(tabId, tail);
    return admitted;
  }, []);
  /**
   * Save the exact snapshot the person requested. If they keep typing during
   * the atomic write, retain their newer buffer as dirty instead of claiming it
   * was saved along with the older snapshot.
   */
  const saveMarkdownDocument = (tabId: string, title: string): Promise<void> =>
    queueMarkdownWrite(tabId, () => writeMarkdownDocument(tabId, title));
  /** The write itself. Only ever called from the document's own queue. */
  const writeMarkdownDocument = async (tabId: string, title: string): Promise<void> => {
    const tab = workspaceTabsRef.current.tabs.find((item) => item.id === tabId);
    if (!tab || tab.kind !== 'markdown') return;

    // A draft becomes a file here, and only here. Native owns the name rule and
    // refuses one that is taken, so a save can fail and the document stays a
    // draft the person can rename and save again.
    if (!isSavedMarkdownTab(tab)) {
      const created = await createMarkdownWorkspaceFile(tab.threadId, title, tab.content);
      setWorkspaceTabs((current) => updateMarkdownTab(current, tabId, {
        title: created.name,
        path: created.path,
        metadata: created,
        savedContent: tab.content,
      }));
      setFilesVersion((version) => version + 1);
      setChangesVersion((version) => version + 1);
      return;
    }

    // Snapshot only at the save boundary. The write always happens before a
    // rename, so a failed rename leaves the original file and its newly saved
    // content in one consistent location.
    const content = tab.content;
    const sourcePath = tab.path;
    let metadata = tab.metadata;
    if (tab.content !== tab.savedContent) {
      metadata = await writeWorkspaceFile(sourcePath, content, metadata.modifiedAt);
      setWorkspaceTabs((current) => {
        return updateMarkdownTab(current, tabId, {
          metadata,
          savedContent: content,
        });
      });
      setChangesVersion((version) => version + 1);
    }

    if (title === tab.title) return;
    const renamed = await renameMarkdownWorkspaceFile(tab.threadId, sourcePath, title);
    setWorkspaceTabs((current) => reconcileRenamedWorkspacePath(current, sourcePath, renamed));
    setFilesVersion((version) => version + 1);
    setChangesVersion((version) => version + 1);
  };
  /**
   * The agent that writes the open Markdown document.
   *
   * It lives here rather than inside the document view because a turn outlives
   * the surface: a person may switch tabs while an agent is working, and the
   * session must still be stoppable, and the document still restorable, from
   * whatever is on screen afterwards.
   */
  const documentAgent = useDocumentAgent({
    read: (tabId) => {
      const tab = workspaceTabsRef.current.tabs.find((item) => item.id === tabId);
      return tab?.kind === 'markdown' ? tab : null;
    },
    flush: (tabId) => {
      const tab = workspaceTabsRef.current.tabs.find((item) => item.id === tabId);
      return tab?.kind === 'markdown'
        ? saveMarkdownDocument(tabId, tab.title)
        : Promise.reject(new Error('This document is no longer open.'));
    },
    adopt: (tabId, content, metadata) => {
      setWorkspaceTabs((current) => updateMarkdownTab(current, tabId, {
        content,
        savedContent: content,
        metadata,
      }));
      setChangesVersion((version) => version + 1);
    },
    queueWrite: queueMarkdownWrite,
  });
  const documentAgentRef = useRef(documentAgent);
  documentAgentRef.current = documentAgent;
  /**
   * Bring the document an agent is working in back on screen.
   *
   * One turn runs at a time, so every other document's prompt is disabled while
   * one is live. Without a way back to it - across worktrees, since the tab may
   * belong to another one - that limit becomes a dead end with nothing to click.
   */
  const openDocumentAgentRun = useCallback((): void => {
    const run = documentAgentRef.current.state.run;
    if (!run) return;
    if (activeThreadIdRef.current !== run.threadId) openThreadWorkspace(run.threadId);
    setWorkspaceTabs((current) => activateTab(current, run.tabId));
  }, [openThreadWorkspace]);
  // A document turn belongs to the workspace it runs in. Opening another
  // worktree takes the document, its Stop control, and any recovery it may need
  // off screen, so the turn ends and the document goes back to its pre-turn
  // bytes rather than being written to behind an unrelated workspace.
  useEffect(() => {
    documentAgentRef.current.stop();
  }, [activeThreadId]);
  const reconnectWorkspaceConversation = async (conversationId: string): Promise<void> => {
    await resumeManagedConversation(conversationId);
  };
  const renderWorkspaceTabContent = (tab: WorkspaceTab): React.JSX.Element => {
    const composerOwnsTab = composerOwnerTab?.id === tab.id;
    return (
      <WorkspaceTabContent
        tab={tab}
        worktreePath={activeThread?.worktreePath ?? null}
        bottomInset={composerOwnsTab ? composerClearance.height + composerClearance.gap : 0}
        currentTask={planWorkContext?.currentTask ?? null}
        snapshots={restoredConversationSnapshots}
        resumeState={tab.kind === 'chat' && tab.sessionId ? conversationResumeStates[tab.sessionId] : undefined}
        onReconnect={reconnectWorkspaceConversation}
        onStartNewChat={startNewHarnessChat}
        onOpenOutput={(conversationId, output) => setWorkspaceTabs((current) => openOutputTab(current, {
          ...output,
          conversationId,
        }))}
        onConversationStateChange={(conversationId, state) => {
          setHarnessConversationStates((current) => current[conversationId] === state
            ? current
            : { ...current, [conversationId]: state });
          if (['ready', 'idle', 'failed', 'closed'].includes(state)) void refreshTasks();
        }}
        onSnapshotLoaded={(conversationId, snapshot) => {
          setRestoredConversationSnapshots((current) => ({
            ...current,
            [conversationId]: snapshot,
          }));
        }}
        onViewChanges={showGitChanges}
        onReviewChanges={showGitReview}
        agentOwnedDocumentId={documentAgent.state.run?.tabId ?? null}
        onMarkdownChange={(markdown, content) => setWorkspaceTabs((current) => updateMarkdownTab(current, markdown.id, {
          content,
        }))}
        onMarkdownSave={saveMarkdownDocument}
        onEditDiagnosticsChange={(edit, hasErrors) => setWorkspaceTabs((current) => updateEditTab(current, edit.path, { hasErrors }))}
        onEditChange={(edit, content) => setWorkspaceTabs((current) => updateEditTab(current, edit.path, {
          content,
          dirty: content !== edit.savedContent,
        }))}
        onEditSave={async (edit) => {
          if (edit.content === null) return;
          const metadata = await writeWorkspaceFile(edit.path, edit.content, edit.metadata?.modifiedAt);
          setWorkspaceTabs((current) => updateEditTab(current, edit.path, {
            dirty: false,
            savedContent: edit.content,
            metadata,
          }));
          setChangesVersion((version) => version + 1);
        }}
        onDiffModeChange={(diff, mode) => setWorkspaceTabs((current) => updateDiffTab(current, diff.path, { mode }))}
        onDiffChange={(diff, content) => setWorkspaceTabs((current) => updateDiffTab(current, diff.path, {
          content,
          dirty: content !== diff.savedContent,
        }))}
        onDiffSave={async (diff) => {
          if (diff.content === null || diff.mode !== 'edit') return;
          await writeWorkspaceFile(diff.path, diff.content);
          setWorkspaceTabs((current) => updateDiffTab(current, diff.path, {
            dirty: false,
            savedContent: diff.content,
          }));
          setChangesVersion((version) => version + 1);
        }}
        onFixReviewFinding={fixReviewFindingWithAI}
        onCloseTerminal={closeWorkspaceTab}
        planInspectorHost={planInspectorHost}
        onNavigate={navigate}
        onBindPlanRepository={bindPlanRepositoryForPlan}
        onStartPlanImplementation={startPlanImplementation}
        terminalAgents={promptTerminalAgents}
        onSubmitToTerminalAgent={submitTerminalAgentPrompt}
      />
    );
  };
  const activateWorkspaceTab = (id: string): void => {
    const tab = workspaceTabs.tabs.find((item) => item.id === id);
    if (!tab || tab.id === workspaceTabs.activeId) return;
    const activate = (): void => {
      if (tab.kind === 'chat' && tab.threadId) setActiveThreadId(tab.threadId);
      if (tab.kind === 'plan') {
        setWorkspaceRailVisibility((current) => ({ ...current, filesPanelOpen: true }));
      }
      setWorkspaceTabs((current) => activateTab(current, id));
    };
    if (activeWorkspaceTab?.kind === 'plan') {
      void confirmLeave().then((mayLeave) => { if (mayLeave) activate(); });
      return;
    }
    activate();
  };
  const renderWorkspaceTabStrip = (
    tabs: WorkspaceTab[],
    activeId: string,
    allowNewChat = true,
  ): React.JSX.Element => (
    <WorkspaceTabs
      tabs={tabs}
      activeId={activeId}
      onActivate={activateWorkspaceTab}
      onClose={closeWorkspaceTab}
      onNewTerminal={createTerminalTab}
      onNewMarkdown={() => void createMarkdownTab()}
      onNewPlan={createPlanTab}
      onNewHarnessChat={startNewHarnessChat}
      onNewTerminalAgent={createTerminalAgentTab}
      onManageAgents={openAgentSettings}
      canUseTerminals={activeThread !== null}
      onRename={renameWorkspaceTab}
      onTogglePin={(id) => setWorkspaceTabs((current) => toggleTabPinned(current, id))}
      onSplit={moveWorkspaceTabToSplit}
      agentOwnedTabId={documentAgent.state.run?.tabId ?? null}
      allowNewChat={allowNewChat}
    />
  );
  /**
   * Where the one docked prompt box can send, built once for both composers so
   * the control cannot offer different destinations depending on the aim it
   * currently has.
   */
  const promptTerminalTabs: PromptTerminalTabOption[] = activeThread
    ? workspaceTabs.tabs.flatMap((tab) =>
      // A resumed agent session is offered alongside a freshly launched agent:
      // both are an agent waiting on a keyboard in this worktree, and the prompt
      // box reaches them the same way.
      tab.kind === 'terminal'
      && tab.threadId === activeThread.id
      && tab.launch.kind !== 'shell'
        ? [{
          tabId: tab.id,
          threadId: tab.threadId,
          slotId: tab.slotId,
          title: tab.title,
          agentId: tab.launch.kind === 'agent' ? tab.launch.agentId : null,
          agentName: tab.launch.agentName,
          icon: tab.launch.icon,
        }]
        : [],
    )
    : [];
  const selectedPromptTerminalTabId = promptTerminalTabs.some(
    (terminal) => terminal.tabId === pinnedPromptTerminalTabId,
  )
    ? pinnedPromptTerminalTabId
    : null;
  const promptDestination: PromptDestinationOptions | undefined = activeThread
    ? {
      threadId: activeThread.id,
      activeConversationId: composerOwnerTab?.kind === 'chat' ? composerOwnerTab.sessionId : null,
      activeConversationTitle: composerOwnerTab?.kind === 'chat' ? composerOwnerTab.title : UNTITLED_CHAT_TITLE,
      hasMultipleConversations: hasMultipleConversationTargets,
      documents: openWorkspaceDocuments.map((document) => ({ tabId: document.id, title: document.title })),
      selectedDocumentTabId: promptDocument?.id ?? null,
      terminalTabs: promptTerminalTabs,
      selectedTerminalTabId: selectedPromptTerminalTabId,
      // Choosing a conversation releases the document too: it may still be open
      // in the other half of a split, and a released pick must not re-claim the
      // prompt the moment the conversation opens.
      onOpenConversation: async (item) => {
        const opened = await openSavedConversation(item);
        if (opened) {
          setPinnedPromptDocumentId(null);
          setPinnedPromptTerminalTabId(null);
        }
        return opened;
      },
      onNewConversation: () => {
        setPinnedPromptDocumentId(null);
        setPinnedPromptTerminalTabId(null);
        createChat();
      },
      onSelectConversation: () => {
        setPinnedPromptDocumentId(null);
        setPinnedPromptTerminalTabId(null);
      },
      // Revealed before it is aimed at, unless a pane is already showing it -
      // activating a tab that lives in the split pane would shuffle what the
      // main pane is showing, and the person can already see it there.
      onSelectDocument: (tabId) => {
        setPinnedPromptDocumentId(tabId);
        setPinnedPromptTerminalTabId(null);
        if (!visibleWorkspaceDocuments.some((document) => document.id === tabId)) {
          activateWorkspaceTab(tabId);
        }
      },
      // Revealed before it is aimed at, on the same rule as a document: nobody
      // should be typing at an agent they cannot see. A terminal already showing
      // in the split pane is left where it is, since activating it would shuffle
      // what the main pane shows.
      onSelectTerminalTab: (tabId) => {
        setPinnedPromptDocumentId(null);
        setPinnedPromptTerminalTabId(tabId);
        if (!centreWorkspaceTabs.some((tab) => tab?.id === tabId)) activateWorkspaceTab(tabId);
      },
    }
    : undefined;

  const renderLiveTaskChat = (conversationId: string): React.JSX.Element => (
    <HarnessThreadView
      key={conversationId}
      conversationId={conversationId}
      initialSnapshot={activeTaskSnapshot}
      resumeState={conversationResumeStates[conversationId]}
      worktreePath={activeThread?.worktreePath ?? null}
      bottomInset={composerClearance.height + composerClearance.gap}
      onViewChanges={showGitChanges}
      onReviewChanges={showGitReview}
      onReconnect={() => reconnectWorkspaceConversation(conversationId)}
      onStartNewChat={() => {
        activeTaskConversationRef.current = null;
        setActiveTaskConversationId(null);
      }}
      onStateChange={(state) => {
        setHarnessConversationStates((current) => current[conversationId] === state
          ? current
          : { ...current, [conversationId]: state });
        if (['ready', 'idle', 'failed', 'closed'].includes(state)) void refreshTasks();
      }}
    />
  );

  return (
    <ActivePlanWorkProvider value={planWorkContext}>
      {/* First chrome row. On macOS the native traffic lights are overlaid on
          the webview and own their own hit area, so the left controls start
          clear of them instead of fighting for the same pixels. */}
      <header
        className={
          'win-nav fixed inset-x-0 top-0 z-[80] flex h-9 items-center border-b border-border bg-sidebar/95 pr-2 backdrop-blur-xl select-none ' +
          (isFullscreen ? 'pl-2' : 'pl-[80px]')
        }
        onMouseDown={handleTitleBarMouseDown}
        onDoubleClick={handleTitleBarDoubleClick}
      >
        <div className="flex items-center gap-1">
          <Tooltip content={sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'} hasHoverIndication={false}>
            <button
              type="button"
              className="flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
              aria-label={sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
              onClick={() => showSidePanel('left', !sidebarOpen)}
            >
              <Icon icon={SidebarToggleGlyph} size="sm" color="inherit" />
            </button>
          </Tooltip>
          <span aria-hidden="true" className="h-4 w-px bg-border" />
          <Tooltip content="Back" hasHoverIndication={false}>
            <button
              type="button"
              className="flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground disabled:opacity-25 disabled:hover:bg-transparent"
              aria-label="Back"
              disabled={!canBack}
              onClick={goBack}
            >
              <Icon icon={BackGlyph} size="sm" color="inherit" />
            </button>
          </Tooltip>
          <Tooltip content="Forward" hasHoverIndication={false}>
            <button
              type="button"
              className="flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground disabled:opacity-25 disabled:hover:bg-transparent"
              aria-label="Forward"
              disabled={!canForward}
              onClick={goForward}
            >
              <Icon icon={ForwardGlyph} size="sm" color="inherit" />
            </button>
          </Tooltip>
        </div>

        {topBarFileName && (
          <div className="pointer-events-none absolute left-1/2 z-10 max-w-[44vw] -translate-x-1/2 truncate text-center text-[12px] font-medium text-muted-foreground">
            {topBarFileName}
          </div>
        )}

        <div className="ml-auto flex items-center gap-1">
          {isLive && activeThread && (
            <Tooltip content="Toggle files panel" hasHoverIndication={false}>
              <button
                className={`flex h-7 w-7 items-center justify-center rounded-sm transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground ${showRight ? 'bg-muted text-foreground' : 'text-muted-foreground'}`}
                aria-label="Toggle files panel"
                aria-pressed={showRight}
                onClick={() => showSidePanel('right', !rightPanel)}
              >
                <Icon icon={PanelToggleGlyph} size="sm" color="inherit" />
              </button>
            </Tooltip>
          )}
          <NotificationBell
            active={route === 'notifications' || (isSettingsRoute && settingsTabForRoute(route) === 'notifications')}
            onOpen={() => (isSettingsRoute && settingsTabForRoute(route) === 'notifications' ? closeSettings() : navigate('settings:notifications'))}
          />
          <Tooltip content={themeMode === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'} hasHoverIndication={false}>
            <button
              className="flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
              aria-label={themeMode === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              onClick={toggleTheme}
            >
              <Icon icon={themeMode === 'dark' ? LightModeGlyph : DarkModeGlyph} size="sm" color="inherit" />
            </button>
          </Tooltip>
          <Tooltip content="Usage across projects" hasHoverIndication={false}>
            <button
              className={`flex h-7 w-7 items-center justify-center rounded-sm transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground ${usageScope ? 'bg-muted text-foreground' : 'text-muted-foreground'}`}
              aria-label="Usage across projects"
              aria-pressed={usageScope?.kind === 'all-projects'}
              onClick={() => openUsage({ kind: 'all-projects' })}
            >
              <Icon icon={UsageGlyph} size="sm" color="inherit" />
            </button>
          </Tooltip>
          {/* One control, two directions. Settings is a full-window page, so the
              chrome that opened it is also where it closes: a second bar inside
              the page could only repeat this button and the title beside it. */}
          <Tooltip content={isSettingsRoute ? 'Close settings (Esc)' : 'Settings'} hasHoverIndication={false}>
            <button
              className={`flex h-7 w-7 items-center justify-center rounded-sm transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground ${isSettingsRoute ? 'bg-muted text-foreground' : 'text-muted-foreground'}`}
              aria-label={isSettingsRoute ? 'Close settings' : 'Settings'}
              aria-pressed={isSettingsRoute}
              onClick={() => (isSettingsRoute ? closeSettings() : navigate('settings'))}
            >
              <Icon icon={isSettingsRoute ? EndGlyph : SettingsGlyph} size="sm" color="inherit" />
            </button>
          </Tooltip>
        </div>
      </header>

      {/* Column 1 — the command rail (Sidebar renders its own <aside>). */}
      <Sidebar
        workspace={workspace}
        activeThreadId={activeThreadId}
        selectedRepositoryId={homeRepositoryId}
        activeTaskConversationId={activeTaskConversationId}
        activePage={isLive ? '' : route}
        width={sidebarWidth}
        onResizeWidth={setSidebarWidth}
        onNavigate={navigate}
        onRepositoryAction={handleRepositoryAction}
        onStartRepositoryWork={startRepositoryWork}
        onRemoveThread={(threadId) => void removeThread(threadId)}
        onDeleteRepository={setRepositoryDeleteTargetId}
        taskState={taskState}
        onOpenTask={openTaskConversation}
        onArchiveTask={archiveTask}
        onLoadMoreTasks={() => void loadMoreTasks()}
        onOpenOrchestrationConversation={openThreadConversation}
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
      {taskWorkspaceError && (
        <div className="fixed left-1/2 top-12 z-[90] w-[min(520px,calc(100vw-32px))] -translate-x-1/2 shadow-floating">
          <Banner
            status="error"
            title="Tasks could not be updated"
            description={taskWorkspaceError}
            container="card"
            isDismissable
            onDismiss={() => setTaskWorkspaceError(null)}
          />
        </div>
      )}
      {repositoryFlowBusy && <span className="sr-only" role="status">Adding Project…</span>}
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
        onCompleted={startNewWorkForImportedRepository}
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
        onCompleted={startNewWorkForImportedRepository}
        completionOperation={repositoryOperation}
        onCancelCompletion={cancelCurrentRepositoryOperation}
      />
      <AlertDialog
        isOpen={repositoryDeleteTargetId !== null}
        onOpenChange={(open) => {
          if (!open) setRepositoryDeleteTargetId(null);
        }}
        title="Delete this Project?"
        description="Its Exec workspaces and conversations will be removed. Repository files will stay on disk."
        actionLabel="Delete Project"
        cancelLabel="Keep Project"
        actionVariant="destructive"
        onAction={() => {
          const repositoryId = repositoryDeleteTargetId;
          setRepositoryDeleteTargetId(null);
          if (repositoryId) void handleDeleteRepository(repositoryId);
        }}
      />
      <AlertDialog
        isOpen={showQuitConfirm}
        onOpenChange={(open) => {
          if (!open) {
            setShowQuitConfirm(false);
            void cancelConsoleClose();
          }
        }}
        title="Quit Exec?"
        description="Are you sure you want to quit Exec? Any active tasks will be stopped."
        actionLabel="Quit"
        cancelLabel="Cancel"
        actionVariant="destructive"
        onAction={() => {
          setShowQuitConfirm(false);
          void quitExec();
        }}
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
        {isLive && activeThread && !hasWorkspaceSplit && (
          <>
            {renderWorkspaceTabStrip(workspaceTabs.tabs, workspaceTabs.activeId)}
            {/* Directly below the tabs and above the canvas: the one line that
                says what the agent is doing. Absent unless a plan is bound to
                this worktree and there is something honest to report. */}
            {planWorkContext && !dismissedPlanWorkStripIds.has(planWorkContext.planId) && (
              <PlanWorkStrip
                context={planWorkContext}
                onOpenPlan={(planId) => { void openPlanInWorkspace(planId); }}
                onDismiss={() => dismissPlanWorkStrip(planWorkContext.planId)}
              />
            )}
            <OrchestrationStripHost
              activeConversationId={
                activeWorkspaceTab?.kind === 'chat' ? activeWorkspaceTab.sessionId : null
              }
              onOpenConversation={(conversationId) => {
                void openSavedConversation({ conversationId });
              }}
            />
            {activeThread && planBaseDrift?.threadId === activeThread.id && (
              <p className="shrink-0 border-b border-border px-3 py-1.5 type-caption text-muted-foreground">
                Base moved since this plan was written ({planBaseDrift.plannedCommit.slice(0, 7)} to {planBaseDrift.currentCommit.slice(0, 7)}).
              </p>
            )}
          </>
        )}
        {/* Home and workspace canvases occupy the same editor column. */}
        <section className="min-h-0 flex-1 overflow-y-auto" hidden={!isHome}>
          <HomePage
            workspace={workspace}
            composer={renderHomeComposer()}
            onOpenRepository={() => void openLocalRepository()}
            onOpenGitHub={() => setRepositoryAction('github')}
            onStartFromScratch={() => setRepositoryAction('quick-start')}
            onOpenProfile={() => navigate('profile')}
            notifications={
              <NotificationInbox
                onOpen={(view) => { if (view.action) navigate(view.action.route); }}
                onViewAll={() => navigate('notifications')}
              />
            }
          />
        </section>
        <section className="min-h-0 flex-1 overflow-hidden" hidden={!isLive}>
          {hasWorkspaceSplit && splitWorkspaceTab && primaryWorkspaceTab && !activeTaskConversationId ? (
            <div
              ref={workspaceSplitContainerRef}
              className="grid h-full min-w-0 grid-cols-[minmax(0,1fr)_1px_minmax(0,1fr)]"
              style={effectiveWorkspaceSplitLeftWidth === null
                ? undefined
                : {
                    gridTemplateColumns: `minmax(${workspaceSplitBounds.min}px, ${effectiveWorkspaceSplitLeftWidth}px) 1px minmax(${workspaceSplitBounds.min}px, 1fr)`,
                  }}
            >
              {workspaceSplit?.side === 'left' && (
                <section aria-label="Left workspace split" className="flex min-h-0 min-w-0 flex-col overflow-hidden">
                  {renderWorkspaceTabStrip([splitWorkspaceTab], splitWorkspaceTab.id, false)}
                  <div className="min-h-0 flex-1 overflow-hidden">
                    <ExecErrorBoundary scope="center" resetKeys={[activeThread?.id, splitWorkspaceTab.id]}>
                      {renderWorkspaceTabContent(splitWorkspaceTab)}
                    </ExecErrorBoundary>
                  </div>
                </section>
              )}
              {workspaceSplit?.side === 'left' && (
                effectiveWorkspaceSplitLeftWidth === null
                  ? <div aria-hidden="true" className="bg-border" />
                  : <WorkspaceSplitResizeHandle
                      width={effectiveWorkspaceSplitLeftWidth}
                      bounds={workspaceSplitBounds}
                      onRequestWidth={requestWorkspaceSplitResize}
                    />
              )}
              <section aria-label="Main workspace split" className="flex min-h-0 min-w-0 flex-col overflow-hidden">
                {renderWorkspaceTabStrip(primaryWorkspaceTabs, primaryWorkspaceTab.id)}
                {planWorkContext && !dismissedPlanWorkStripIds.has(planWorkContext.planId) && (
                  <PlanWorkStrip
                    context={planWorkContext}
                    onOpenPlan={(planId) => { void openPlanInWorkspace(planId); }}
                    onDismiss={() => dismissPlanWorkStrip(planWorkContext.planId)}
                  />
                )}
                <OrchestrationStripHost
                  activeConversationId={
                    primaryWorkspaceTab?.kind === 'chat' ? primaryWorkspaceTab.sessionId : null
                  }
                  onOpenConversation={(conversationId) => {
                    void openSavedConversation({ conversationId });
                  }}
                />
                {planBaseDrift && planBaseDrift.threadId === activeThread?.id && (
                  <p className="shrink-0 border-b border-border px-3 py-1.5 type-caption text-muted-foreground">
                    Base moved since this plan was written ({planBaseDrift.plannedCommit.slice(0, 7)} to {planBaseDrift.currentCommit.slice(0, 7)}).
                  </p>
                )}
                <div className="min-h-0 flex-1 overflow-hidden">
                  <ExecErrorBoundary scope="center" resetKeys={[activeThread?.id, primaryWorkspaceTab.id]}>
                    {renderWorkspaceTabContent(primaryWorkspaceTab)}
                  </ExecErrorBoundary>
                </div>
              </section>
              {workspaceSplit?.side === 'right' && (
                <>
                  {effectiveWorkspaceSplitLeftWidth === null
                    ? <div aria-hidden="true" className="bg-border" />
                    : <WorkspaceSplitResizeHandle
                        width={effectiveWorkspaceSplitLeftWidth}
                        bounds={workspaceSplitBounds}
                        onRequestWidth={requestWorkspaceSplitResize}
                      />}
                  <section aria-label="Right workspace split" className="flex min-h-0 min-w-0 flex-col overflow-hidden">
                    {renderWorkspaceTabStrip([splitWorkspaceTab], splitWorkspaceTab.id, false)}
                    <div className="min-h-0 flex-1 overflow-hidden">
                      <ExecErrorBoundary scope="center" resetKeys={[activeThread?.id, splitWorkspaceTab.id]}>
                        {renderWorkspaceTabContent(splitWorkspaceTab)}
                      </ExecErrorBoundary>
                    </div>
                  </section>
                </>
              )}
            </div>
          ) : (
            <ExecErrorBoundary scope="center" resetKeys={[activeThread?.id, activeWorkspaceTab?.id ?? 'empty-workspace']}>
              {activeTaskConversationId ? (
                renderLiveTaskChat(activeTaskConversationId)
              ) : !activeThread ? (
              <div className="flex h-full items-center justify-center px-6 text-center">
                <p className="text-[13px] text-muted-foreground">
                  Choose an agent below and send a task to begin.
                </p>
              </div>
              ) : activeWorkspaceTab ? (
                renderWorkspaceTabContent(activeWorkspaceTab)
              ) : (
                <EmptyWorkspaceWelcome
                  repositoryName={activeRepository?.name ?? null}
                  branch={activeThread?.branch ?? null}
                />
              )}
            </ExecErrorBoundary>
          )}
        </section>
        <section className="relative min-h-0 flex-1 overflow-hidden" hidden={!loopsRoute}>
          {loopsRoute ? (
            <LoopsRoot
              route={loopsRoute}
              projects={workspace.repositories}
              organizationId={activeOrganizationId}
              draftObjective={loopDraft?.objective}
              draftProjectId={loopDraft?.projectId}
              draftNotice={loopDraft?.notice}
              onNavigate={navigate}
              onOpenThread={(threadId) => navigate(`thread:${threadId}`)}
            />
          ) : null}
        </section>
        <section className="min-h-0 flex-1 overflow-hidden" hidden={route !== 'notifications'}>
          {route === 'notifications' ? (
            <NotificationsPage
              onOpen={(view) => { if (view.action) navigate(view.action.route); }}
            />
          ) : null}
        </section>
        <section className="min-h-0 flex-1 overflow-hidden" hidden={!cadenceRoute}>
          {cadenceRoute?.kind === 'plans' ? (
            <PlansPage
              initialView={cadenceRoute.view}
              unavailablePlanIds={new Set(plans
                .filter((plan) => !workspace.repositories.some((repository) => planMatchesRepository(plan, repository)))
                .map((plan) => plan.id))}
              onOpenPlan={(planId) => {
                void openPlanInWorkspace(planId).catch((error: unknown) => {
                  setRepositoryFlowError(errorMessage(error));
                });
              }}
            />
          ) : cadenceRoute?.kind === 'archived-plan' ? (
            <ArchivedPlanPage planId={cadenceRoute.planId} />
          ) : null}
        </section>
        <section className="min-h-0 flex-1 overflow-hidden" hidden={isHome || isLive || isSettingsRoute || route === 'notifications' || !!cadenceRoute || !!loopsRoute}>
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
              onTabChange={(tab) => setRouteDirect(routeForSettingsTab(tab))}
              usage={{
                period: usagePeriod,
                onPeriodChange: setUsagePeriod,
                metric: usageMetric,
                onMetricChange: setUsageMetric,
                overview: globalUsageOverview,
                onProjectSelect: openUsageProject,
                loading: usageAwaitingCurrentPeriod || usageLoading,
                error: usageError,
                hasData: usageHasReport,
                onRetry: refreshUsage,
              }}
              onClose={closeSettings}
              onNavigate={navigate}
              onOpenNotification={(view) => {
                if (view.action) navigate(view.action.route);
              }}
            />
          </div>
        )}

        {usageScope && (
          <UsageModal
            open
            onClose={() => setUsageScope(null)}
            period={usagePeriod}
            onPeriodChange={setUsagePeriod}
            metric={usageMetric}
            onMetricChange={setUsageMetric}
            overview={usageAwaitingCurrentPeriod
              ? { ...modalUsageOverview, updatedLabel: 'Loading local usage…' }
              : usageLoading
                ? { ...modalUsageOverview, updatedLabel: 'Refreshing local usage…' }
                : modalUsageOverview}
            scope={usageScope}
            onProjectSelect={openUsageProject}
            onViewFullUsage={() => {
              setUsageScope(null);
              navigate('settings:usage');
            }}
            loading={usageAwaitingCurrentPeriod || usageLoading}
            error={usageError}
            hasData={usageHasReport}
            onRetry={refreshUsage}
          />
        )}

        {(coreUnavailable || coreRecovering || coreIncompatible) && (
          <div className="absolute inset-0 z-40 flex items-center justify-center bg-background/90 px-6" role="alert">
            <ExecRecovery
              state={coreRecovering ? 'recovering' : coreIncompatible ? 'incompatible' : 'unavailable'}
              message={errorMessage(health.core, 'Exec is preparing.')}
              onRetry={restartCore}
              onRestart={restartExec}
              onQuit={quitExec}
            />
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
                <span className="type-caption flex-1 text-danger">{errorMessage(err)}</span>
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
            hidden={composerDockInsets === null}
            style={composerDockInsets ? { left: composerDockInsets.left, right: composerDockInsets.right } : undefined}
            className={
              'pointer-events-none absolute bottom-0 z-20 flex min-w-0 flex-col items-center px-4 sm:px-6 ' +
              (voiceMode ? 'pb-5' : '')
            }
          >
            <div
              className={
                'pointer-events-auto flex w-full min-w-0 flex-col items-center ' +
                // Keep the prompt at a comfortable typing width instead of
                // letting it stretch across a bare center column. The cap steps
                // down as the side rails close: both rails open keeps the roomy
                // 860px, one open trims to 840px, and none open settles at 820px.
                (sidebarOpen && showRight
                  ? 'max-w-[860px]'
                  : sidebarOpen || showRight
                    ? 'max-w-[840px]'
                    : 'max-w-[820px]')
              }
            >
              {activeTaskConversationId || !activeThread ? (
                renderTaskComposer(activeTask?.scopeId ?? taskState.scopeId, 'docked', !!activeTaskConversationId)
              ) : promptDocument ? (
                /* One prompt box, aimed at one destination. Aimed at a document
                   it edits that document in place rather than opening a
                   conversation about it. Which document is `promptDocument`:
                   the one being looked at, or the one deliberately chosen in
                   the destination control, including in a split pane. */
                <MarkdownDocumentComposer
                  key={promptDocument.id}
                  threadId={promptDocument.threadId}
                  documentTitle={promptDocument.title}
                  destination={promptDestination}
                  phase={documentAgent.state.run?.tabId === promptDocument.id
                    ? documentAgent.state.run.phase
                    : null}
                  activity={documentAgent.state.run?.tabId === promptDocument.id
                    ? documentAgent.state.run.activity
                    : null}
                  startedAt={documentAgent.state.run?.tabId === promptDocument.id
                    ? documentAgent.state.run.startedAt
                    : null}
                  busyElsewhere={documentAgent.state.run !== null
                    && documentAgent.state.run.tabId !== promptDocument.id}
                  recovery={documentAgent.state.run?.tabId === promptDocument.id
                    ? documentAgent.state.run.recovery
                    : null}
                  notice={documentAgent.state.notice?.tabId === promptDocument.id
                    ? documentAgent.state.notice.message
                    : null}
                  canRevert={documentAgent.state.undo?.tabId === promptDocument.id
                    && documentAgent.state.undo.path === promptDocument.path
                    && promptDocument.content === promptDocument.savedContent}
                  onSubmit={(input) => documentAgent.start({ ...input, tabId: promptDocument.id })}
                  onStop={documentAgent.stop}
                  onOpenBusyDocument={openDocumentAgentRun}
                  onRevert={() => documentAgent.revert(promptDocument.id)}
                  onDismissNotice={documentAgent.dismissNotice}
                  onOpenAgentSettings={() => navigate('settings:agents')}
                  onSubmitToTerminalTab={submitTerminalTabPrompt}
                />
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
                  onOpenWork={() => navigate('new')}
                  onEscape={() => undefined}
                />
              ) : activeWorkspaceTab?.kind === 'plan' ? null : (
                <HarnessComposer
                  activeHarnessId={composerOwnerTab?.kind === 'chat' ? composerOwnerTab.harnessId : null}
                  activeModelId={composerOwnerTab?.kind === 'chat' ? composerOwnerTab.selectedModelId : null}
                  activeConversationId={composerOwnerTab?.kind === 'chat' ? composerOwnerTab.sessionId : null}
                  isWorking={composerOwnerTab?.kind === 'chat' && (harnessConversationStates[composerOwnerTab.sessionId ?? ''] === 'working' || harnessConversationStates[composerOwnerTab.sessionId ?? ''] === 'creating')}
                  isUnavailable={storageHealth === 'stalled'}
                  onLoadModels={async (harnessId) => {
                    if (!activeThread) throw new Error('Choose an active worktree before loading models.');
                    return (await getHarnessModels(activeThread.id, harnessId)).models;
                  }}
                  onEnsureSession={ensureHarnessSession}
                  onSubmitText={submitHarnessText}
                  onModelChange={(newModelId) => {
                    if (composerOwnerTab?.kind === 'chat' && composerOwnerTab.id) {
                      setWorkspaceTabs((current) => ({
                        ...current,
                        tabs: current.tabs.map((tab) =>
                          tab.id === composerOwnerTab.id ? { ...tab, selectedModelId: newModelId } : tab
                        ),
                      }));
                    }
                  }}
                  initialText={pendingComposerText}
                  initialPastedTextAttachments={pendingComposerPastedText}
                  focusRequest={workspaceComposerFocusRequest}
                  submitRequest={composerSubmitRequest}
                  sendFailure={composerSendFailure}
                  onSendFailureHandled={(id) => setComposerSendFailure(
                    (current) => current?.id === id ? null : current,
                  )}
                  onSubmitRequestHandled={(id) => setComposerSubmitRequest(
                    (current) => current?.id === id ? null : current,
                  )}
                  contextItems={composerContext}
                  onRemoveContextItem={(id) =>
                    setComposerContext((current) => current.filter((item) => item.id !== id))}
                  onContextCleared={() => setComposerContext([])}
                  onContextConsumed={() => setComposerContext([])}
                  onInitialTextApplied={(text) => {
                    setPendingComposerText((current) => current === text ? '' : current);
                  }}
                  onInitialPastedTextAttachmentsApplied={(attachments) => {
                    setPendingComposerPastedText((current) => (
                      current === attachments ? [] : current
                    ));
                  }}
                  onInvokeCommand={async (conversationId, commandId, commandSlash, argumentText) => {
                    await invokeHarnessCommand(conversationId, commandId, commandSlash, argumentText);
                  }}
                  onInterrupt={async (conversationId) => {
                    await interruptHarnessSession(conversationId);
                  }}
                  onEnterVoice={voiceInputEnabled ? () => setVoiceMode(true) : undefined}
                  onOpenAgentSettings={() => navigate('settings:agents')}
                  destination={promptDestination}
                  terminalAgents={promptTerminalAgents}
                  onSubmitToTerminalAgent={submitTerminalAgentPrompt}
                  onSubmitToTerminalTab={submitTerminalTabPrompt}
                />
              )}
            </div>
          </div>
        )}
      </main>

      {/* Column 3 — files + terminal. Kept mounted while live so the grid
          column can animate open/closed (width driven by --col-right); the
          overflow-hidden column clips its content during the transition. */}
      {isLive && activeThread && (
        <ExecErrorBoundary scope="right" resetKeys={[activeThread.id]}>
        <RightPanel
          rootPath={activeThread?.worktreePath ?? null}
          repository={activeRepository}
          thread={activeThread}
          changesVersion={changesVersion}
          filesVersion={filesVersion}
          gitChangesRequest={gitChangesRequest}
          reviewRequest={reviewRequest}
          unsavedChanges={unsavedWorkspaceChanges}
          activeFilePath={activeFilePath}
          onOpenTerminal={(cwd) =>
            setWorkspaceTabs((current) => openTerminalTab(current, {
              slotId: createTerminalSessionId(),
              title: 'Terminal',
              threadId: activeThread.id,
              cwd,
            }))
          }
          onOpenFile={openWorkspaceFile}
          onWorkspaceEntryRenamed={(fromPath, entry) =>
            setWorkspaceTabs((current) => reconcileRenamedWorkspaceEntry(current, fromPath, entry))}
          onWorkspaceEntryTrashed={(path) =>
            setWorkspaceTabs((current) => removeWorkspaceEntryTabs(current, path))}
          onWorkspaceFilesChanged={() => {
            setFilesVersion((version) => version + 1);
            setChangesVersion((version) => version + 1);
          }}
          getWorkspaceEntryStatus={(path) => {
            const agentTab = workspaceTabs.tabs.find((tab) => tab.id === documentAgent.state.run?.tabId);
            const agentPath = agentTab?.kind === 'markdown' ? agentTab.path : null;
            return {
              dirtyCount: unsavedWorkspaceEntryTabCount(workspaceTabs, path),
              agentIsEditing: agentPath !== null && (agentPath === path || agentPath.startsWith(`${path}/`)),
            };
          }}
          onOpenChange={(change) => openWorkspaceDiff(change, 'head')}
          onOpenReviewFinding={openWorkspaceReviewFinding}
          onOpenUnsavedChange={openUnsavedWorkspaceChange}
          width={rightWidth}
          onResizeWidth={setRightWidth}
          activeConversationId={composerOwnerTab?.kind === 'chat' ? composerOwnerTab.sessionId : null}
          onNewConversation={createChat}
          onResumeAgentSession={resumeAgentSession}
          onContinueAgentSession={continueAgentSession}
          onManageAgents={openAgentSettings}
          onOpenPlan={(planId) => { void openPlanInWorkspace(planId); }}
          activePlanId={activePlanId}
          onPlanInspectorHostChange={setPlanInspectorHost}
          planWork={planWorkContext}
          onAttachReviewContext={(items) =>
            // Attaching the same finding twice is one chip, not two, however
            // many arrive at once.
            setComposerContext((current) => {
              const known = new Set(current.map((item) => item.id));
              return [...current, ...items.filter((item) => !known.has(item.id))];
            })}
          onOpenReviewSettings={() => navigate('settings:agents')}
        />
        </ExecErrorBoundary>
      )}
    </ActivePlanWorkProvider>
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
              <CadenceProvider>
                {/* Loops are local, so this provider sits inside the signed-in
                    gate but needs nothing from the cloud: the attention count in
                    Home and the sidebar comes from this Mac. */}
                <LoopsProvider>
                  {/* Delegation is local too, and shares the same authoritative
                      snapshot the sidebar card and strips read. */}
                  <OrchestrationProvider>
                    {/* The inbox sits inside both, because it shows what either
                        of them produced and reconciles the cloud sources the
                        window owns. */}
                    <NotificationProvider>
                      <ExecConsoleApp />
                    </NotificationProvider>
                  </OrchestrationProvider>
                </LoopsProvider>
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
      <ConsoleFallback>
        <NavigationGuardProvider>
          <HubRoot />
        </NavigationGuardProvider>
      </ConsoleFallback>
    </ThemeProvider>
  </StrictMode>,
);
