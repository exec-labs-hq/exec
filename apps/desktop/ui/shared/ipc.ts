/**
 * Typed helpers over the Tauri bridge — the only place windows touch @tauri-apps/api.
 * Why: keeps `any` out of the protocol seam; every listener and command call is
 * checked against events.ts, so contract drift fails at compile time.
 * How it fits: React components/roots (ui/{overlay,console,auth}/*.tsx)
 * → the ui/shared/react hooks (useCoreEvent/useAppState) → these
 * wrappers → tauri invoke/listen → Rust core. Only the hooks layer calls
 * `on()`; components call the command wrappers directly.
 */
import { invoke } from '@tauri-apps/api/core';
import { emit, listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { openUrl } from '@tauri-apps/plugin-opener';
import { devLastState, devOn } from './dev-bus.js';
import type { ChangeEntry, FileChunk, FileContents, FileMetadata, FileNode, FileSearchPage, Repository, Thread, Workspace } from '../console/workspace-model.js';
import type {
  AcknowledgedResult,
  HarnessEventEnvelope,
  HarnessInventoryItem,
  ModelsListResult,
  SessionReadyResult,
} from '../../../../packages/core/src/harness-host/protocol.js';
import { errorMessage, type OperationSnapshot, type ServiceError } from './operations.js';
import type {
  LoopDefinitionInput,
  LoopDiagnostics,
  LoopRun,
  LoopState,
  LoopView,
  LoopWorkspaceEntry,
  ReportRead,
  RunLocation,
  StartRunOutcome,
} from './loop-types.js';
import type {
  InboxFilter,
  Notification,
  NotificationSummary,
} from './notification-types.js';
import type {
  OrchestrationSettings,
  Role,
  RoleInput,
  RunView,
  Skill,
  SkillInput,
  SkillInstallation,
  StartedWorker,
} from './orchestration-types.js';
import type {
  CreateOrganizationResult,
  InviteResponse,
  OrganizationBootstrap,
  OrganizationInvitation,
  OrganizationInvitationsPage,
  OrganizationMembersPage,
  OrganizationOperation,
  OrganizationRole,
  OrganizationSummary,
} from './organization-types.js';
import type {
  CommentState,
  CreatePlanInput,
  CurrentTaskRead,
  IngestResult,
  PlanDetail,
  PlanPriority,
  PlanListPage,
  PublishDocumentInput,
  PublishResult,
  PublishSubPlanInput,
  RemotePlan,
  WorkingPlanReadResult,
  WorkingPlanWriteResult,
  PlanContentDriftResult,
  PlanGitPropagationObservation,
  AIReviewPreparation,
} from './plan-types.js';
import {
  gitFileAtBaseArgs,
  gitFileAtHeadArgs,
  gitReviewStatusArgs,
  gitStatusArgs,
} from './ipc-contracts.js';
import {
  callFinite,
  FINITE_COMMAND_TIMEOUT_MS,
  HARNESS_COMMAND_TIMEOUT_MS,
} from './finite-call.js';
import {
  EVENTS,
  type PermissionSnapshot,
  type PublicUser,
  type ErrorPayload,
  type ServiceHealthPayload,
  type EventPayloadMap,
  type Mode,
  type StateChangedPayload,
} from './events.js';

export interface HarnessLedgerItem {
  id: string;
  sequence: number;
  source: 'user' | 'harness' | 'host';
  kind: string;
  turnId: string | null;
  parentItemId: string | null;
  textContent: string | null;
  payloadJson: string | null;
  contentSha256: string | null;
  createdAt: number;
  recovered?: boolean;
  postSettlement?: boolean;
  contentBlocks: HarnessContentBlock[];
  contentBlocksTruncated: boolean;
}

export type SafeContentTarget =
  | { kind: 'file'; path: string }
  | { kind: 'url'; url: string }
  | { kind: 'source'; path: string; line: number; column: number | null }
  | { kind: 'unavailable' };

export type HarnessContentBlockStorage =
  | { kind: 'inline_text'; text: string }
  | { kind: 'inline_json'; value: unknown }
  | { kind: 'artifact'; artifactId: string }
  | { kind: 'reference'; target: SafeContentTarget };

export interface HarnessContentBlock {
  id: string;
  blockKey: string;
  ordinal: number;
  contentModelVersion: number;
  semanticType: string;
  relation: string | null;
  label: string | null;
  mediaType: string | null;
  revision: number;
  storage: HarnessContentBlockStorage;
  metadata: Record<string, unknown> | null;
  complete: boolean;
  contentSha256: string | null;
  byteCount: number | null;
}

export interface HarnessContentBlockPage {
  blocks: HarnessContentBlock[];
  hasMore: boolean;
}

export interface HarnessConversationBinding {
  id: string;
  threadId: string;
  title: string;
  harnessId: string;
  nativeSessionId: string | null;
  selectedModelId: string | null;
  adapterVersion: string | null;
  state: string;
  lastSequence: number;
  createdAt: number;
  updatedAt: number;
}

/** How much durable work a saved conversation is doing right now. */
export type ConversationListActivity = 'working' | 'preparing' | 'needs_attention' | 'idle';

/** One compact row in the Conversations list. Metadata only, never a timeline. */
export interface ConversationListItem {
  conversationId: string;
  title: string;
  agentId: string | null;
  /** Last-known human label; null when Exec has never seen this agent's catalog. */
  agentDisplayName: string | null;
  modelId: string | null;
  modelDisplayName: string | null;
  activity: ConversationListActivity;
  updatedAt: number;
  isActive: boolean;
}

export interface ConversationListPage {
  items: ConversationListItem[];
  /** Null at the end of history. Opaque: it carries no authority. */
  nextCursor: string | null;
}

/** The page size the Conversations list requests. Rust owns the hard bound. */
export const CONVERSATION_PAGE_SIZE = 50;

export type TaskState = ConversationListActivity;

export interface TaskSummary {
  conversationId: string;
  scopeId: string;
  title: string;
  harnessDisplayName: string | null;
  modelDisplayName: string | null;
  state: TaskState;
  updatedAt: number;
}

export interface TaskPage {
  scopeId: string;
  tasks: TaskSummary[];
  nextCursor: string | null;
}

export const TASK_PAGE_SIZE = 50;

/**
 * Browser-only conversation fixture.
 *
 * It exists so the Conversations pane can be reviewed with real row density,
 * label fallbacks, and paging behaviour without a native store. Native builds
 * never reach it: `MOCK` is false whenever the Tauri runtime is present.
 */
function mockConversationPage(cursor: string | null, limit: number): ConversationListPage {
  const hour = 3_600;
  const nowSeconds = Math.floor(Date.now() / 1000);
  const seeds: Array<Partial<ConversationListItem> & { title: string }> = [
    { title: 'Fix request admission', agentDisplayName: 'Pi', modelDisplayName: 'Claude Sonnet', activity: 'working', isActive: true },
    { title: 'Voice isolation review', agentDisplayName: 'Codex', modelDisplayName: 'GPT-5.6' },
    { title: 'SQLite recovery audit after the crash loop', agentDisplayName: 'Codex', modelDisplayName: null },
    { title: 'Preparing worktree migration', agentDisplayName: 'Claude Code', modelDisplayName: 'Opus', activity: 'preparing' },
    { title: 'Kimi transcript mismatch', agentDisplayName: null, modelDisplayName: null, activity: 'needs_attention' },
  ];
  const offset = cursor ? Number.parseInt(cursor.split(':')[1] ?? '0', 10) : 0;
  const items = Array.from({ length: Math.min(limit, 120 - offset) }, (_, index) => {
    const position = offset + index;
    const seed = seeds[position % seeds.length]!;
    return {
      conversationId: `mock-conversation-${position}`,
      title: position < seeds.length ? seed.title : `${seed.title} ${position}`,
      agentId: seed.agentDisplayName ? 'codex' : null,
      agentDisplayName: seed.agentDisplayName ?? null,
      modelId: seed.modelDisplayName ? 'mock-model' : null,
      modelDisplayName: seed.modelDisplayName ?? null,
      activity: seed.activity ?? 'idle',
      updatedAt: nowSeconds - position * 7 * hour,
      isActive: position === 0,
    } satisfies ConversationListItem;
  });
  const next = offset + items.length;
  return { items, nextCursor: next >= 120 ? null : `v1:${next}:mock` };
}

export interface HarnessConversationSnapshot {
  binding: HarnessConversationBinding;
  items: HarnessLedgerItem[];
  turns: HarnessLedgerTurn[];
}

export interface HarnessLedgerTurn {
  id: string;
  userItemId: string;
  ordinal: number;
  lifecycleState: string | null;
  terminalState: 'completed' | 'interrupted' | 'failed' | 'cancelled' | null;
  terminalAssistantContract: 'required' | 'optional' | 'not_applicable' | null;
  outputDisposition:
    | 'present'
    | 'recovered'
    | 'partial'
    | 'missing'
    | 'unverified_empty'
    | 'intentionally_empty'
    | null;
  integrityState: string | null;
  integrityCode: string | null;
  settledAt: number | null;
  completedAt: number | null;
}

export interface HarnessArtifactRange {
  artifactId: string;
  offset: number;
  byteCount: number;
  totalBytes: number;
  dataBase64: string;
}

/** The vendor-native inventory returned by the Rust-owned Harness Host. */
export interface HarnessInventory {
  op: 'inventory.refresh';
  items: HarnessInventoryItem[];
}

export interface TranscriptIntegrityReport {
  integrity: {
    healthy: boolean;
    durationMs: number;
    database: {
    schemaCurrent: boolean;
    quickCheckFailures: number;
    foreignKeyViolations: number;
    sequenceConflicts: number;
    lastSequenceMismatches: number;
    canonicalIdentityViolations: number;
    revisionViolations: number;
    outputDispositionMismatches: number;
    contentBlockViolations: number;
    incompleteTurns: number;
    };
    artifacts: {
    objects: number;
    referencedObjects: number;
    bytes: number;
    missingFiles: number;
    sizeMismatches: number;
    digestMismatches: number;
    pathMismatches: number;
    brokenReferences: number;
    };
    staging: {
    activeIngests: number;
    expiredIngests: number;
    missingFiles: number;
    orphanFiles: number;
    oldOrphanFiles: number;
    };
  };
  runtime: {
    framesObserved: number;
    durableCommits: number;
    rejectedFrames: number;
    persistenceFailures: number;
    sessionQuarantines: number;
    hostEpochFailures: number;
    artifactStreamsOpened: number;
    artifactStreamsFinalized: number;
    artifactFailures: number;
    artifactBytesFinalized: number;
  };
}

/** One repository's explicit local data-sharing state. */
export interface RepositorySharingStatus {
  repositoryId: string;
  mode: 'local_only' | 'share_for_improvement';
  policyId: string | null;
  effectiveAt: number | null;
}

// --- UI-only dev mode ---------------------------------------------------------
// True when the page is served by plain `vite` in a browser (no Tauri runtime),
// i.e. `npm run ui`. There every Tauri call would throw, so listeners/commands
// route through the in-memory mock bus (dev-bus.ts) and the dev toolbar drives
// state by hand. `import.meta.env.DEV` is false in `vite build`, so this whole
// branch is dead-code-eliminated from the shipped app — and `make dev` (Tauri)
// keeps MOCK false because `__TAURI_INTERNALS__` is present.
// `import.meta.env` is a Vite injection, so it is absent when this module is
// imported by a plain Node test runner. Optional access keeps importing the
// module side-effect-free outside the bundler rather than throwing at load.
const MOCK =
  import.meta.env?.DEV === true &&
  typeof window !== 'undefined' &&
  !('__TAURI_INTERNALS__' in window);

// Fire-and-forget stand-in for a command in mock mode: log it and resolve, so
// the UI behaves exactly as if the core accepted the call (results, if any,
// arrive as events the toolbar replays).
const mockCmd = (name: string, args?: unknown): Promise<void> => {
  console.debug(`[ui-dev] ${name}`, args ?? '');
  return Promise.resolve();
};

// --- finite command watchdog --------------------------------------------------
// Deadline/normalization policy lives in finite-call.ts so it can be unit
// tested; this file only binds it to the real Tauri seam.

/**
 * Report host unresponsiveness through the same channel the Rust host uses, so
 * existing health banners and the Restart action light up without a second,
 * parallel health mechanism.
 */
const reportHostUnresponsive = (command: string): void => {
  console.error(`[ipc] finite command '${command}' exceeded ${FINITE_COMMAND_TIMEOUT_MS}ms`);
  const payload: ServiceHealthPayload = {
    service: 'core',
    state: 'unavailable',
    message: 'Exec stopped responding.',
    retryable: true,
  };
  // Best effort: the health banner is a recovery affordance, and the caller
  // already receives a terminal structured error regardless.
  void emit(EVENTS.serviceHealth, payload).catch(() => {
    console.error('[ipc] host-unresponsive health could not be published');
  });
};

const invokeFinite = <T>(command: string, args?: Record<string, unknown>): Promise<T> =>
  callFinite<T>({ invoke, onUnresponsive: reportHostUnresponsive }, command, args);

/**
 * Invoke a command that can enter the Harness Host bridge path.
 *
 * Separate from {@link invokeFinite} because these commands are bounded by the
 * composed native deadline, which is far above the local-command policy. Running
 * them under the local deadline is what made a merely slow coding agent look
 * like a dead application.
 */
const invokeHarness = <T>(command: string, args?: Record<string, unknown>): Promise<T> =>
  callFinite<T>(
    { invoke, onUnresponsive: reportHostUnresponsive, timeoutMs: HARNESS_COMMAND_TIMEOUT_MS },
    command,
    args,
  );

// --- listening (core → window) ----------------------------------------------

/**
 * Subscribe to a core event with the payload type inferred from the name.
 * Returns tauri's unlisten function — call it on teardown or listeners leak
 * across the webview's lifetime. Components must NOT call this directly:
 * useCoreEvent (ui/shared/react) owns the mount/unmount + StrictMode
 * double-mount teardown dance a raw call here would get wrong.
 */
export function on<E extends keyof EventPayloadMap>(
  event: E,
  handler: (payload: EventPayloadMap[E]) => void,
): Promise<UnlistenFn> {
  if (MOCK) return Promise.resolve(devOn(event, handler));
  return listen<EventPayloadMap[E]>(event, (e) => handler(e.payload));
}

// --- emitting (window → core, event not command) ------------------------------

/**
 * console:ready ack — the one event a window *emits* (everything else it only
 * hears). Flow F's zero-audio-gap rule (report §9): the core shows the console
 * first and collapses the pill ONLY after this ack, so at no frame is neither
 * face visible mid-session. Payload is EmptyPayload — the name is the message.
 */
export const emitConsoleReady = (): Promise<void> =>
  MOCK ? mockCmd('emitConsoleReady') : emit(EVENTS.consoleReady, {});

// --- Clerk to native authentication bridge -----------------------------------

/**
 * Publish the webview's current Clerk session to native services.
 *
 * Native derives the organization from this exact signed token. The renderer
 * never supplies a separate Workspace value that could drift from its bearer.
 */
export const syncClerkSession = ({ token, expiresAt, user }: {
  token: string;
  expiresAt: number;
  user: PublicUser;
}): Promise<void> => MOCK
  ? Promise.resolve()
  : invokeFinite('sync_clerk_session', {
    session: { token, expires_at: expiresAt, user },
  });

export const clearClerkSession = (): Promise<void> => MOCK
  ? Promise.resolve()
  : invokeFinite('clear_clerk_session');

export const clerkOAuthCallbackUrl = (): Promise<string> => MOCK
  ? Promise.resolve('exec://auth/callback')
  : invokeFinite('clerk_oauth_callback_url');

export const takeClerkOAuthCallback = (): Promise<string | null> => MOCK
  ? Promise.resolve(null)
  : invokeFinite('take_clerk_oauth_callback');

let mockClerkClientToken: string | null = null;

export const getClerkClientToken = (key: string): Promise<string | null> => MOCK
  ? Promise.resolve(mockClerkClientToken)
  : invokeFinite('get_clerk_client_token', { key });

export const saveClerkClientToken = (key: string, value: string): Promise<void> => {
  if (MOCK) {
    mockClerkClientToken = value;
    return Promise.resolve();
  }
  return invokeFinite('save_clerk_client_token', { key, value });
};

export const clearClerkClientToken = (key: string): Promise<void> => {
  if (MOCK) {
    mockClerkClientToken = null;
    return Promise.resolve();
  }
  return invokeFinite('clear_clerk_client_token', { key });
};

export const getServiceHealth = (): Promise<ServiceHealthPayload[]> =>
  MOCK ? Promise.resolve([
    { service: 'core', state: 'healthy', message: 'Exec is ready.', retryable: false },
    { service: 'audio', state: 'healthy', message: 'Voice service is ready.', retryable: false },
  ]) : invokeFinite('get_service_health');

/** Relaunch the complete Exec application after exhausted internal recovery. */
export const restartExec = (): Promise<void> =>
  MOCK ? mockCmd('restart_exec') : invokeFinite('restart_exec');

/** Exit Exec through the native controlled-shutdown path. */
export const quitExec = (): Promise<void> =>
  MOCK ? mockCmd('quit_exec') : invokeFinite('quit_exec');

/** Acknowledge or cancel the Exec Console close request, clearing the force-hide fallback timer. */
export const cancelConsoleClose = (): Promise<void> =>
  MOCK ? Promise.resolve() : invokeFinite('cancel_console_close');

/** Internal-only recovery used by capability-specific screens. */
export const restartCoreService = (): Promise<void> =>
  MOCK ? mockCmd('restart_core_service') : invokeFinite('restart_core_service');

// --- persisted repository/thread workspaces --------------------------------------

let mockWorkspace: Workspace | undefined;
const getMockWorkspace = async (): Promise<Workspace> => {
  if (!mockWorkspace) {
    const { SAMPLE_WORKSPACE } = await import('../console/workspace-model.js');
    mockWorkspace = structuredClone(SAMPLE_WORKSPACE);
  }
  return mockWorkspace;
};

/** Hydrates the rail from Rust-owned SQLite. For example, a native restart
 * returns the same repository paths and thread worktree pointers as the last run. */
export const loadWorkspace = (): Promise<Workspace> =>
  MOCK
    ? getMockWorkspace().then((workspace) => ({
        ...workspace,
        threads: workspace.threads.filter((thread) => thread.state === 'active'),
      }))
    : invokeFinite<Workspace>('load_workspace');

/** Load bounded Task navigation metadata. Conversation bodies are fetched
 * only when opened through the shared canonical ledger API. */
export const loadTasks = (
  cursor: string | null = null,
  limit = TASK_PAGE_SIZE,
): Promise<TaskPage> =>
  MOCK
    ? Promise.resolve({ scopeId: 'browser-task-scope', tasks: [], nextCursor: null })
    : invokeFinite<TaskPage>('load_tasks', { cursor, limit });

export interface RepositoryDefaults {
  repositoriesRoot: string;
}

/** The Rust host resolves this path so the WebView never guesses a platform home directory. */
export const getRepositoryDefaults = (): Promise<RepositoryDefaults> =>
  MOCK
    ? Promise.resolve({ repositoriesRoot: '/mock/exec/repositories' })
    : invokeFinite<RepositoryDefaults>('get_repository_defaults');

/**
 * One metadata-only page of the saved conversations in one worktree.
 *
 * Browsing history never reads transcript items, tool bodies, or attachments:
 * a conversation's timeline is loaded only when it is opened.
 */
export const listHarnessConversationPage = (
  threadId: string,
  cursor: string | null,
  limit = CONVERSATION_PAGE_SIZE,
): Promise<ConversationListPage> =>
  MOCK
    ? Promise.resolve(mockConversationPage(cursor, limit))
    : invokeFinite<ConversationListPage>('harness_thread_conversation_page', {
      thread_id: threadId,
      cursor,
      limit,
    });

/** Save a person-chosen title in the durable local conversation ledger. */
export const renameHarnessConversation = (
  conversationId: string,
  title: string,
): Promise<void> =>
  MOCK
    ? Promise.resolve()
    : invokeFinite('harness_conversation_rename', {
      conversation_id: conversationId,
      title,
    });

/** Conversations backed by sessions admitted in the current Harness Host epoch. */
export const listCurrentHarnessConversations = (
  threadId: string,
): Promise<ConversationListItem[]> =>
  MOCK
    ? Promise.resolve(mockConversationPage(null, CONVERSATION_PAGE_SIZE).items.filter((item) => item.isActive))
    : invokeFinite<ConversationListItem[]>('harness_thread_current_conversations', {
      thread_id: threadId,
    });

/**
 * Open one saved conversation: claim the worktree's durable restore pointer and
 * read the page that paints it, in one store operation.
 *
 * The pointer and the painted history therefore cannot disagree, so a restart
 * returns to the conversation the person opened. Native resume is a separate,
 * later, best-effort step.
 */
export const openHarnessConversation = (conversationId: string): Promise<HarnessConversationSnapshot> =>
  MOCK
    ? Promise.reject(new Error('Saved conversations are unavailable in the browser preview.'))
    : invokeFinite<HarnessConversationSnapshot>('harness_conversation_open', {
      conversation_id: conversationId,
    });

/** Read the exact conversation selected by a worktree's durable restore
 * pointer. The timeline is local history and may render before the native
 * harness is asked to reconnect. */
export const restoreHarnessConversation = (threadId: string): Promise<HarnessConversationSnapshot | null> =>
  MOCK
    ? Promise.resolve(null)
    : invokeFinite<{ conversation: HarnessConversationSnapshot | null }>('harness_thread_restore', { thread_id: threadId })
        .then(({ conversation }) => conversation);

/** Refresh all installed coding harnesses without exposing process details to React. */
export const getHarnessInventory = (harnessId?: string): Promise<HarnessInventory> =>
  MOCK
    ? Promise.resolve({ op: 'inventory.refresh', items: [] })
    : invokeHarness<HarnessInventory>('harness_inventory', harnessId ? { harness_id: harnessId } : undefined);

/** Lazily read one selected agent's native model catalog for this worktree. */
export const getHarnessModels = (threadId: string, harnessId: string): Promise<ModelsListResult> =>
  MOCK
    ? Promise.resolve({ op: 'models.list', harnessId, models: [] })
    : invokeHarness<ModelsListResult>('harness_models', {
      thread_id: threadId,
      harness_id: harnessId,
    });

export const getPlanHarnessModels = (
  planId: string,
  repositoryId: string,
  harnessId: string,
): Promise<ModelsListResult> =>
  MOCK
    ? Promise.resolve({ op: 'models.list', harnessId, models: [] })
    : invokeHarness<ModelsListResult>('plan_harness_models', {
      plan_id: planId,
      repository_id: repositoryId,
      harness_id: harnessId,
    });

/** Persist whether one installed, ready coding agent appears in the composer. */
export const setHarnessEnabled = (
  harnessId: string,
  enabled: boolean,
): Promise<HarnessInventory> =>
  MOCK
    ? Promise.resolve({ op: 'inventory.refresh', items: [] })
    : invokeHarness<HarnessInventory>('harness_set_enabled', {
      harness_id: harnessId,
      enabled,
    });

/** Run the read-only, payload-free local transcript integrity audit. */
export const getTranscriptIntegrity = (): Promise<TranscriptIntegrityReport> =>
  MOCK
    ? Promise.reject(new Error('Transcript integrity is unavailable in the browser preview.'))
    : invokeFinite<TranscriptIntegrityReport>('harness_transcript_integrity');

/** Persist a validated executable override, restart the managed host, and return fresh inventory. */
export const setHarnessExecutablePath = (
  harnessId: string,
  targetId: string,
  executablePath?: string | null,
): Promise<HarnessInventory> =>
  MOCK
    ? Promise.resolve({ op: 'inventory.refresh', items: [] })
    : invokeHarness<HarnessInventory>('harness_set_executable_path', {
      harness_id: harnessId,
      target_id: targetId,
      executable_path: executablePath ?? null,
    });

/** Open an adapter-declared local configuration file, never a renderer path. */
export const openHarnessConfiguration = (harnessId: string, targetId: string): Promise<void> =>
  MOCK
    ? mockCmd('harness_open_configuration', { harnessId, targetId })
    : invokeHarness('harness_open_configuration', { harness_id: harnessId, target_id: targetId });

/** Store a harness-specific API key in the OS keychain and return fresh inventory. */
export const setHarnessApiKey = (
  harnessId: string,
  targetId: string,
  apiKey?: string | null,
): Promise<HarnessInventory> =>
  MOCK
    ? Promise.resolve({ op: 'inventory.refresh', items: [] })
    : invokeHarness<HarnessInventory>('harness_set_api_key', {
      harness_id: harnessId,
      target_id: targetId,
      api_key: apiKey ?? null,
    });

/** Start a vendor-owned sign-in flow for the selected harness. */
export const startHarnessSignIn = (harnessId: string, targetId: string): Promise<void> =>
  MOCK
    ? mockCmd('harness_start_sign_in', { harnessId, targetId })
    : invoke('harness_start_sign_in', { harness_id: harnessId, target_id: targetId });

/** Read repository-scoped collection states. No status implies no sharing. */
export const getRepositorySharingStatuses = (): Promise<RepositorySharingStatus[]> =>
  MOCK
    ? Promise.resolve([])
    : invokeFinite<RepositorySharingStatus[]>('collection_repository_sharing_statuses');

/** Explicitly opt one repository into future eligible collection. */
export const enableRepositorySharing = (repositoryId: string): Promise<RepositorySharingStatus> =>
  MOCK
    ? Promise.resolve({ repositoryId, mode: 'share_for_improvement', policyId: 'preview', effectiveAt: Date.now() })
    : invokeFinite<RepositorySharingStatus>('collection_enable_repository_sharing', { repository_id: repositoryId });

/** Stop new records from entering the repository's collection outbox. */
export const disableRepositorySharing = (repositoryId: string): Promise<boolean> =>
  MOCK
    ? Promise.resolve(true)
    : invokeFinite<boolean>('collection_disable_repository_sharing', { repository_id: repositoryId });

// --- agent sessions --------------------------------------------------------------
//
// Feature: `planning/features/2026-09-07-filesystem-backed-agent-sessions.md`.
//
// The whole surface speaks in opaque ids. There is no path, no provider
// directory, no native session id, and no argument anywhere in these types, in
// either direction: native code resolves all of it at the moment of an action
// from data it owns.

/** The closed set of failure detail this feature returns. */
export type AgentSessionReason =
  | 'source_unavailable'
  | 'source_permission_denied'
  | 'source_changed'
  | 'source_format_changed'
  | 'source_limited'
  | 'repository_unavailable'
  | 'working_copy_unavailable'
  | 'resume_unsupported'
  | 'destination_unavailable'
  | 'catalog_changed'
  | 'timed_out'
  | 'internal';

export type AgentSessionStatus =
  | 'uninitialized'
  | 'ready'
  | 'empty'
  | 'partial'
  | 'failed'
  | 'changed';

/** Evidence state for one integration enabled in Settings. */
export type IntegrationCoverageState =
  | 'ready'
  | 'no_local_history'
  | 'no_matching_project'
  | 'unsupported_history'
  | 'unsupported_version'
  | 'permission_needed'
  | 'partial'
  | 'limited'
  | 'timed_out'
  | 'unavailable';

/** A path-free summary of what an enabled agent contributed to a surface. */
export interface IntegrationCoverage {
  integrationId: string;
  displayName: string;
  state: IntegrationCoverageState;
  recordsExamined: number;
  recordsAdmitted: number;
  recordsOmitted: number;
  stale: boolean;
}

export interface AgentSessionSummary {
  /** Process-local, snapshot-scoped. Never a path and never bookmarkable. */
  id: string;
  /** `exec` is a conversation Exec owns; `provider` is one it has never opened. */
  origin: 'exec' | 'provider';
  experience: 'managed' | 'terminal';
  agentId: string;
  title: string;
  /** Seconds since the Unix epoch. */
  updatedAt: number;
  resume: 'available' | 'unavailable';
  resumeReason: AgentSessionReason | null;
  /** Present only when this session belongs to another worktree. */
  workingCopyLabel: string | null;
  canContinue: boolean;
  stale: boolean;
}

export interface AgentSessionCatalogPage {
  repositoryId: string;
  generation: number;
  status: AgentSessionStatus;
  rows: AgentSessionSummary[];
  /** Exactly one entry for every currently enabled integration. */
  coverage: IntegrationCoverage[];
  nextCursor: string | null;
  updatedAt: number | null;
  reason: AgentSessionReason | null;
  total: number;
}

export interface AgentSessionResumeOutcome {
  kind: 'terminal';
  ticketId: string;
  threadId: string;
  title: string;
  agentId: string;
  agentName: string;
  icon: string;
}

/** Local, repository-scoped accounting returned by the native usage reader. */
export type CodingHarnessUsageAccuracy = 'harness_reported' | 'partial' | 'unavailable';

export interface CodingHarnessUsageCost {
  currency: string;
  costUsd: number | null;
  accuracy: CodingHarnessUsageAccuracy;
}

export interface CodingHarnessUsageSummary {
  inputTokens: number;
  outputTokens: number;
  cachedReadTokens: number;
  cachedWriteTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  cost: CodingHarnessUsageCost;
}

export interface CodingHarnessDailyUsage {
  day: string;
  summary: CodingHarnessUsageSummary;
}

export interface CodingHarnessUsageByHarness {
  harnessId: string;
  displayName: string;
  sessionsWithUsage: number;
  summary: CodingHarnessUsageSummary;
  daily: CodingHarnessDailyUsage[];
}

export interface CodingHarnessRepositoryUsage {
  repositoryId: string;
  repositoryName: string;
  summary: CodingHarnessUsageSummary;
  byHarness: CodingHarnessUsageByHarness[];
  daily: CodingHarnessDailyUsage[];
}

export interface CodingHarnessUsageSource {
  harnessId: string;
  displayName: string;
  status: 'available' | 'absent' | 'partial' | 'limited' | 'unavailable';
  recordsRead: number;
  sessionsWithUsage: number;
}

export interface CodingHarnessModelUsage {
  modelId: string;
  displayName: string;
  harnesses: string[];
  sessionsWithUsage: number;
  summary: CodingHarnessUsageSummary;
}

/** Numeric-only local history projection. It never includes transcript text or paths. */
export interface CodingHarnessUsageReport {
  generatedAt: number;
  lookbackDays: number;
  summary: CodingHarnessUsageSummary;
  repositories: CodingHarnessRepositoryUsage[];
  models: CodingHarnessModelUsage[];
  sources: CodingHarnessUsageSource[];
  /** Exactly one entry for every currently enabled integration. */
  coverage: IntegrationCoverage[];
}

/**
 * A composed continuation.
 *
 * Note what is absent: the message. The handover names the location of the
 * prior session and stays in native memory; this side carries a single-use
 * ticket that the delivering command redeems natively -
 * {@link sendHarnessText} for a chat agent, {@link ptyWriteAgentPrompt} for a
 * terminal agent. There is nothing for JavaScript to do with the text except
 * hand it straight back.
 */
export type AgentSessionContinueOutcome =
  | { kind: 'managed'; harnessId: string; ticketId: string; displayText: string }
  | { kind: 'terminal'; agentId: string; agentName: string; icon: string; ticketId: string };

/** One page of the current snapshot. Never starts a scan. */
export const agentSessionCatalogPage = (
  repositoryId: string,
  cursor: string | null,
  limit?: number,
): Promise<AgentSessionCatalogPage> =>
  MOCK
    ? Promise.resolve({
      repositoryId,
      generation: 0,
      status: 'empty',
      rows: [],
      coverage: [],
      nextCursor: null,
      updatedAt: null,
      reason: null,
      total: 0,
    })
    : invokeFinite('agent_session_catalog_page', {
      repository_id: repositoryId,
      cursor,
      limit,
    });

/** Rebuild the snapshot and return its first page. Single-flight in native. */
export const agentSessionCatalogRefresh = (
  repositoryId: string,
  threadId: string | null,
  limit?: number,
): Promise<AgentSessionCatalogPage> =>
  MOCK
    ? Promise.resolve({
      repositoryId,
      generation: 0,
      status: 'empty',
      rows: [],
      coverage: [],
      nextCursor: null,
      updatedAt: null,
      reason: null,
      total: 0,
    })
    : invokeFinite('agent_session_catalog_refresh', {
      repository_id: repositoryId,
      thread_id: threadId,
      limit,
    });

function mockCodingHarnessUsageReport(lookbackDays: number): CodingHarnessUsageReport {
  const now = new Date();
  const day = (offset: number): string => {
    const value = new Date(now);
    value.setDate(value.getDate() - offset);
    return value.toISOString().slice(0, 10);
  };
  const cost = (costUsd: number | null, accuracy: CodingHarnessUsageAccuracy): CodingHarnessUsageCost => ({
    currency: 'USD',
    costUsd,
    accuracy,
  });
  const summary = (
    inputTokens: number,
    outputTokens: number,
    cachedReadTokens: number,
    cachedWriteTokens: number,
    reasoningTokens: number,
    costUsd: number | null,
    accuracy: CodingHarnessUsageAccuracy,
  ): CodingHarnessUsageSummary => ({
    inputTokens,
    outputTokens,
    cachedReadTokens,
    cachedWriteTokens,
    reasoningTokens,
    totalTokens: inputTokens + outputTokens,
    cost: cost(costUsd, accuracy),
  });
  const codexDaily = [
    { day: day(2), summary: summary(198_000, 30_000, 36_000, 9_800, 7_400, null, 'unavailable') },
    { day: day(0), summary: summary(52_100, 10_400, 2_300, 1_100, 1_000, null, 'unavailable') },
  ];
  const piDaily = [
    { day: day(1), summary: summary(278_000, 48_100, 55_000, 13_000, 10_500, 2.55, 'harness_reported') },
    { day: day(0), summary: summary(234_000, 36_000, 58_000, 14_900, 10_500, 2.55, 'harness_reported') },
  ];
  const execDaily = [
    ...codexDaily.slice(0, 1),
    ...piDaily.slice(0, 1),
    { day: day(0), summary: summary(286_100, 46_400, 60_300, 16_000, 11_500, 2.55, 'partial') },
  ];
  const tuneDaily = [
    { day: day(2), summary: summary(100_000, 15_000, 20_000, 5_000, 3_000, 0.8, 'harness_reported') },
    { day: day(1), summary: summary(145_000, 25_000, 32_000, 8_000, 6_000, 0.95, 'harness_reported') },
    { day: day(0), summary: summary(197_800, 31_300, 45_100, 8_200, 6_600, 1.67, 'harness_reported') },
  ];
  const tune = summary(442_800, 71_300, 97_100, 21_200, 15_600, 3.42, 'harness_reported');
  const exec = summary(762_100, 124_500, 151_300, 38_800, 29_400, 5.1, 'partial');
  const isTodayOnly = lookbackDays === 1;
  return {
    generatedAt: Math.floor(Date.now() / 1_000),
    lookbackDays,
    summary: isTodayOnly
      ? summary(483_900, 77_700, 105_400, 24_200, 18_100, 4.22, 'partial')
      : summary(1_204_900, 195_800, 248_400, 60_000, 45_000, 8.52, 'partial'),
    repositories: [
      {
        repositoryId: 'p-exec',
        repositoryName: 'exec',
        summary: exec,
        byHarness: [
          {
            harnessId: 'pi',
            displayName: 'Pi',
            sessionsWithUsage: 3,
            summary: summary(512_000, 84_100, 113_000, 27_900, 21_000, 5.10, 'harness_reported'),
            daily: piDaily,
          },
          {
            harnessId: 'codex',
            displayName: 'Codex',
            sessionsWithUsage: 2,
            summary: summary(250_100, 40_400, 38_300, 10_900, 8_400, null, 'unavailable'),
            daily: codexDaily,
          },
        ],
        daily: execDaily,
      },
      {
        repositoryId: 'p-tune',
        repositoryName: 'tune-rpa',
        summary: tune,
        byHarness: [
          {
            harnessId: 'opencode',
            displayName: 'OpenCode',
            sessionsWithUsage: 2,
            summary: tune,
            daily: tuneDaily,
          },
        ],
        daily: tuneDaily,
      },
    ],
    models: [],
    sources: [
      { harnessId: 'codex', displayName: 'Codex', status: 'available', recordsRead: 12, sessionsWithUsage: 2 },
      { harnessId: 'opencode', displayName: 'OpenCode', status: 'available', recordsRead: 8, sessionsWithUsage: 2 },
      { harnessId: 'pi', displayName: 'Pi', status: 'available', recordsRead: 9, sessionsWithUsage: 3 },
      { harnessId: 'claude_code', displayName: 'Claude Code', status: 'partial', recordsRead: 4, sessionsWithUsage: 1 },
    ],
    coverage: [
      { integrationId: 'antigravity', displayName: 'Antigravity', state: 'unsupported_history', recordsExamined: 0, recordsAdmitted: 0, recordsOmitted: 0, stale: false },
      { integrationId: 'claude_code', displayName: 'Claude Code', state: 'partial', recordsExamined: 4, recordsAdmitted: 4, recordsOmitted: 0, stale: false },
      { integrationId: 'codex', displayName: 'Codex', state: 'ready', recordsExamined: 12, recordsAdmitted: 12, recordsOmitted: 0, stale: false },
      { integrationId: 'opencode', displayName: 'OpenCode', state: 'ready', recordsExamined: 8, recordsAdmitted: 8, recordsOmitted: 0, stale: false },
      { integrationId: 'pi', displayName: 'Pi', state: 'ready', recordsExamined: 9, recordsAdmitted: 9, recordsOmitted: 0, stale: false },
    ],
  };
}

/**
 * Read the bounded local coding-usage projection for visible repositories.
 * Native owns provider paths and repository identity matching.  The renderer
 * can only choose its owned repository and a finite lookback window.
 */
export const getCodingHarnessUsageReport = (
  repositoryId: string | null,
  lookbackDays: number,
): Promise<CodingHarnessUsageReport> =>
  MOCK
    ? Promise.resolve(mockCodingHarnessUsageReport(lookbackDays))
    : invokeFinite<CodingHarnessUsageReport>('coding_harness_usage_report', {
      repository_id: repositoryId,
      lookback_days: lookbackDays,
    });

/** Reopen one session in the provider's native terminal UI. */
export const agentSessionResume = (
  repositoryId: string,
  sessionId: string,
  threadId: string | null,
): Promise<AgentSessionResumeOutcome> =>
  MOCK
    ? Promise.reject(new Error('Agent sessions are unavailable in the browser preview.'))
    : invokeFinite('agent_session_resume', {
      repository_id: repositoryId,
      session_id: sessionId,
      thread_id: threadId,
    });

/**
 * Compose the handover that starts a new session from a previous one.
 *
 * Chat and terminal destinations both, validated natively against the catalog
 * that owns each: enabled harnesses for one, the curated terminal agents for
 * the other.
 */
export const agentSessionContinue = (
  repositoryId: string,
  sessionId: string,
  destinationAgentId: string,
  threadId: string | null,
): Promise<AgentSessionContinueOutcome> =>
  MOCK
    ? Promise.reject(new Error('Agent sessions are unavailable in the browser preview.'))
    : invokeFinite('agent_session_continue', {
      repository_id: repositoryId,
      session_id: sessionId,
      destination_agent_id: destinationAgentId,
      thread_id: threadId,
    });

/** Subscribe to validated native harness events for the active conversation. */
export const onHarnessEvent = (handler: (event: HarnessEventEnvelope) => void): Promise<UnlistenFn> =>
  MOCK ? Promise.resolve(() => {}) : listen<HarnessEventEnvelope>('harness:event', (event) => handler(event.payload));

/** Reload one conversation after the native event stream reported a gap. */
export const onHarnessResynchronise = (handler: (conversationId: string) => void): Promise<UnlistenFn> =>
  MOCK ? Promise.resolve(() => {}) : listen<string>('harness:resynchronise', (event) => handler(event.payload));

export interface HarnessPersistenceFailure {
  conversationId: string;
  execTurnId: string | null;
  category: string;
  scope: 'session' | 'global';
}

/** Observe safe, payload-free persistence failures for visible turn recovery. */
export const onHarnessPersistenceFailure = (
  handler: (failure: HarnessPersistenceFailure) => void,
): Promise<UnlistenFn> => MOCK
  ? Promise.resolve(() => {})
  : listen<HarnessPersistenceFailure>('harness:persistence-failure', (event) => handler(event.payload));

export type HarnessStorageHealthState = 'healthy' | 'degraded' | 'stalled';

/** Observe the payload-free health of the local transcript writer. */
export const onHarnessStorageHealth = (
  handler: (state: HarnessStorageHealthState) => void,
): Promise<UnlistenFn> => MOCK
  ? Promise.resolve(() => {})
  : listen<{ state: HarnessStorageHealthState }>('harness:storage-health', (event) => handler(event.payload.state));

export const createHarnessSession = (
  threadId: string,
  harnessId: string,
  modelId?: string | null,
): Promise<SessionReadyResult> =>
  MOCK
    ? Promise.reject(new Error('Coding agents are unavailable in the browser preview.'))
    : invokeHarness('harness_session_create', { thread_id: threadId, harness_id: harnessId, model_id: modelId ?? null });

export const resumeHarnessSession = (conversationId: string): Promise<SessionReadyResult> =>
  MOCK
    ? Promise.reject(new Error('Coding agents are unavailable in the browser preview.'))
    : invokeHarness('harness_session_resume', { conversation_id: conversationId });

/** A large clipboard paste that native code stores in private conversation storage. */
export interface PastedTextAttachmentInput {
  text: string;
}

export const sendHarnessText = (
  conversationId: string,
  text: string,
  pastedTextAttachments: readonly PastedTextAttachmentInput[] = [],
  displayText?: string,
  /**
   * A continuation ticket from {@link agentSessionContinue}.
   *
   * When present, native code supplies the handover itself and `text` is
   * ignored. This is how a session location reaches a destination agent
   * without ever existing in the renderer.
   */
  continuationTicket?: string,
  /**
   * The vendor-native reasoning effort selected for this message.
   *
   * Opaque on purpose: it came from the coding agent's own model catalog and is
   * handed back to it unchanged. Omitted when the model has no effort dial, in
   * which case the agent keeps whatever effort the conversation already had.
   */
  effort?: string | null,
): Promise<AcknowledgedResult> =>
  MOCK
    ? Promise.reject(new Error('Coding agents are unavailable in the browser preview.'))
    : invokeHarness('harness_session_send', {
      conversation_id: conversationId,
      text,
      pasted_text_attachments: pastedTextAttachments,
      display_text: displayText,
      continuation_ticket: continuationTicket,
      effort: effort ?? null,
    });

/** Cooperatively stop the active native turn without closing its chat. */
export const interruptHarnessSession = (conversationId: string): Promise<AcknowledgedResult> =>
  MOCK
    ? Promise.reject(new Error('Coding agents are unavailable in the browser preview.'))
    : invokeHarness('harness_session_interrupt', { conversation_id: conversationId });

/** Close a native chat and release its adapter-side resources. */
export const closeHarnessSession = (conversationId: string): Promise<AcknowledgedResult> =>
  MOCK
    ? Promise.resolve({ op: 'acknowledged' })
    : invokeHarness('harness_session_close', { conversation_id: conversationId });

export const createPlanHarnessSession = (
  planId: string,
  repositoryId: string,
  harnessId: string,
  modelId?: string | null,
): Promise<SessionReadyResult> =>
  MOCK
    ? Promise.reject(new Error('Coding agents are unavailable in the browser preview.'))
    : invokeHarness('plan_harness_session_create', {
      plan_id: planId,
      repository_id: repositoryId,
      harness_id: harnessId,
      model_id: modelId ?? null,
    });

export const sendPlanHarnessText = (
  planId: string,
  sessionId: string,
  text: string,
): Promise<AcknowledgedResult> =>
  MOCK
    ? Promise.reject(new Error('Coding agents are unavailable in the browser preview.'))
    : invokeHarness('plan_harness_session_send', {
      plan_id: planId,
      session_id: sessionId,
      text,
    });

export const interruptPlanHarnessSession = (
  planId: string,
  sessionId: string,
): Promise<AcknowledgedResult> =>
  MOCK
    ? Promise.reject(new Error('Coding agents are unavailable in the browser preview.'))
    : invokeHarness('plan_harness_session_interrupt', {
      plan_id: planId,
      session_id: sessionId,
    });

export const closePlanHarnessSession = (
  planId: string,
  sessionId: string,
): Promise<AcknowledgedResult> =>
  MOCK
    ? Promise.resolve({ op: 'acknowledged', sessionId })
    : invokeHarness('plan_harness_session_close', {
      plan_id: planId,
      session_id: sessionId,
    });

/**
 * The short-lived session behind one Markdown document turn.
 *
 * Deliberately separate from a chat session: a document turn creates no durable
 * conversation, appears in no transcript, and is owned by the thread whose
 * worktree holds the file rather than by a conversation a person can reopen.
 */
export const createDocumentHarnessSession = (
  threadId: string,
  harnessId: string,
  modelId?: string | null,
): Promise<SessionReadyResult> =>
  MOCK
    ? Promise.reject(new Error('Coding agents are unavailable in the browser preview.'))
    : invokeHarness('document_harness_session_create', {
      thread_id: threadId,
      harness_id: harnessId,
      model_id: modelId ?? null,
    });

export const sendDocumentHarnessText = (
  threadId: string,
  sessionId: string,
  text: string,
): Promise<AcknowledgedResult> =>
  MOCK
    ? Promise.reject(new Error('Coding agents are unavailable in the browser preview.'))
    : invokeHarness('document_harness_session_send', {
      thread_id: threadId,
      session_id: sessionId,
      text,
    });

export const closeDocumentHarnessSession = (
  threadId: string,
  sessionId: string,
): Promise<AcknowledgedResult> =>
  MOCK
    ? Promise.resolve({ op: 'acknowledged', sessionId })
    : invokeHarness('document_harness_session_close', {
      thread_id: threadId,
      session_id: sessionId,
    });

/** Durably archive one standalone Task after its coding session has stopped. */
export const archiveTaskConversation = (conversationId: string): Promise<{ conversationId: string }> =>
  MOCK
    ? Promise.resolve({ conversationId })
    : invokeHarness<{ conversationId: string }>('archive_task_conversation', { conversation_id: conversationId });

export const invokeHarnessCommand = (
  conversationId: string,
  commandId: string,
  commandSlash: string,
  argumentText?: string | null,
): Promise<AcknowledgedResult> =>
  MOCK
    ? Promise.reject(new Error('Coding agents are unavailable in the browser preview.'))
    : invokeHarness('harness_session_invoke_command', {
      conversation_id: conversationId,
      command_id: commandId,
      command_slash: commandSlash,
      argument_text: argumentText ?? null,
    });

/** Reply to a pending native approval or question for one owned conversation. */
export const respondToHarnessRequest = (
  conversationId: string,
  nativeRequestId: string,
  response: Record<string, unknown>,
): Promise<AcknowledgedResult> =>
  MOCK
    ? Promise.reject(new Error('Coding agents are unavailable in the browser preview.'))
    : invokeHarness('harness_session_respond', {
      conversation_id: conversationId,
      native_request_id: nativeRequestId,
      response,
    });

export const getHarnessConversationSnapshot = (
  conversationId: string,
  afterSequence?: number,
): Promise<HarnessConversationSnapshot> =>
  MOCK
    ? Promise.reject(new Error('Coding agents are unavailable in the browser preview.'))
    : invokeFinite('harness_conversation_snapshot', {
      conversation_id: conversationId,
      ...(afterSequence === undefined ? {} : { after_sequence: afterSequence }),
    });

export const getHarnessConversationPageBefore = (
  conversationId: string,
  beforeSequence: number | null,
  limit = 200,
): Promise<HarnessConversationSnapshot> =>
  MOCK
    ? Promise.reject(new Error('Coding agents are unavailable in the browser preview.'))
    : invokeFinite('harness_conversation_snapshot', {
      conversation_id: conversationId,
      before_sequence: beforeSequence,
      limit,
    });

export const readHarnessArtifactRange = (
  artifactId: string,
  offset: number,
  length: number,
): Promise<HarnessArtifactRange> =>
  MOCK
    ? Promise.reject(new Error('Local output is unavailable in the browser preview.'))
    : invokeFinite('harness_artifact_read_range', {
      artifact_id: artifactId,
      offset,
      length,
    });

export const getHarnessItemContentBlocks = (
  itemId: string,
  afterOrdinal: number,
  limit = 64,
): Promise<HarnessContentBlockPage> =>
  MOCK
    ? Promise.reject(new Error('Saved content is unavailable in the browser preview.'))
    : invokeFinite('harness_item_content_blocks', {
      item_id: itemId,
      after_ordinal: afterOrdinal,
      limit,
    });

export interface ItemArtifactSummary {
  artifactId: string;
  byteCount: number;
  mediaType: string;
  storagePath: string;
}

export const getHarnessItemArtifacts = (
  itemId: string,
): Promise<ItemArtifactSummary[]> =>
  MOCK
    ? Promise.resolve([])
    : invokeFinite('harness_item_artifacts', { item_id: itemId });

export const saveHarnessArtifactCopy = (
  artifactId: string,
  suggestedName: string,
): Promise<boolean> =>
  MOCK
    ? Promise.resolve(false)
    : invoke<boolean>('harness_artifact_save_copy', {
      artifact_id: artifactId,
      suggested_name: suggestedName,
    });

export const openHarnessArtifactLocal = (artifactId: string): Promise<void> =>
  MOCK
    ? Promise.reject(new Error('Local output is unavailable in the browser preview.'))
    : invokeFinite('harness_artifact_open_local', { artifact_id: artifactId });

export const deleteRepository = (repositoryId: string): Promise<void> =>
  MOCK ? Promise.resolve() : invokeFinite('delete_repository', { repository_id: repositoryId });

export const pickFolder = (title?: string): Promise<string | null> =>
  // Interactive native dialog: no wall-clock deadline, because the user may take
  // arbitrarily long to choose. The host settles the promise on both selection
  // and cancellation, which is what prevents the original hang.
  MOCK ? Promise.resolve('/mock/repositories') : invoke<string | null>('pick_folder', { title });

export const readDirectory = async (path: string): Promise<FileNode[]> => {
  if (!MOCK) return invokeFinite<FileNode[]>('read_dir', { path });
  const { SAMPLE_FILES } = await import('../console/workspace-model.js');
  return structuredClone(SAMPLE_FILES);
};

/** Create exactly one item beneath the supplied active-worktree folder. */
export const createWorkspaceEntry = (
  threadId: string,
  parentPath: string,
  name: string,
  kind: FileNode['kind'],
): Promise<FileNode> =>
  MOCK
    ? Promise.resolve({ name, path: `${parentPath.replace(/\/$/, '')}/${name}`, kind })
    : invokeFinite<FileNode>('create_workspace_entry', {
      thread_id: threadId,
      parent_path: parentPath,
      name,
      kind,
    });

/** Rename exactly one item in the active worktree without replacing another item. */
export const renameWorkspaceEntry = (
  threadId: string,
  path: string,
  name: string,
): Promise<FileNode> =>
  MOCK
    ? Promise.resolve({ name, path: `${path.slice(0, path.length - (path.split('/').at(-1)?.length ?? 0))}${name}`, kind: 'file' })
    : invokeFinite<FileNode>('rename_workspace_entry', { thread_id: threadId, path, name });

/** Copy an operating-system file reference, suitable for Finder paste. */
export const copyWorkspaceEntry = (threadId: string, path: string): Promise<void> =>
  MOCK ? Promise.resolve() : invokeFinite('copy_workspace_entry', { thread_id: threadId, path });

/** Move an active-worktree item to the operating system Trash. */
export const trashWorkspaceEntry = (threadId: string, path: string): Promise<void> =>
  MOCK ? Promise.resolve() : invokeFinite('trash_workspace_entry', { thread_id: threadId, path });

/** Reveal an active-worktree item in Finder without accepting an arbitrary machine path. */
export const revealWorkspaceEntry = (threadId: string, path: string): Promise<void> =>
  MOCK ? Promise.resolve() : invokeFinite('reveal_workspace_entry', { thread_id: threadId, path });

const registerMockRepository = async (path: string): Promise<Repository> => {
  const workspace = await getMockWorkspace();
  const existing = workspace.repositories.find((repository) => repository.path === path);
  if (existing) return existing;
  const now = Date.now();
  const repository: Repository = {
    id: crypto.randomUUID(), name: path.split('/').filter(Boolean).at(-1) ?? 'Repository', path,
    baseBranch: 'main', origin: 'local', color: 'var(--color-act)', createdAt: now, updatedAt: now,
  };
  workspace.repositories.unshift(repository);
  return repository;
};

export const startClone = (url: string, location: string): Promise<OperationSnapshot<Repository>> =>
  MOCK
    ? registerMockRepository(`${location}/${url.replace(/\/$/, '').split('/').at(-1)?.replace(/\.git$/, '') ?? 'repo'}`).then((repository) => ({
        id: crypto.randomUUID(), kind: 'clone_repository', state: 'succeeded', phase: 'complete',
        message: 'Repository cloned.', startedAtMs: Date.now(), lastProgressAtMs: Date.now(), result: repository,
      }))
    : invokeFinite<OperationSnapshot<Repository>>('start_clone', { url, location });

export type ScaffoldTemplate = 'empty' | 'nextjs' | 'fastapi';
export interface ScaffoldRequirements {
  nodeAvailable: boolean;
  pythonAvailable: boolean;
  installer: 'homebrew' | 'winget' | null;
}
export const checkScaffoldRequirements = (template: ScaffoldTemplate): Promise<ScaffoldRequirements> =>
  MOCK
    ? Promise.resolve({ nodeAvailable: true, pythonAvailable: true, installer: 'homebrew' })
    : invokeFinite<ScaffoldRequirements>('check_scaffold_requirements', { template });

export const startInstallScaffoldRequirement = (
  requirement: 'node' | 'python',
  installer: 'homebrew' | 'winget',
): Promise<OperationSnapshot> =>
  MOCK
    ? Promise.resolve({ id: crypto.randomUUID(), kind: 'install_runtime', state: 'succeeded', phase: 'complete', message: 'Installation complete.', startedAtMs: Date.now(), lastProgressAtMs: Date.now() })
    : invokeFinite<OperationSnapshot>('start_install_scaffold_requirement', { requirement, installer });

export const startScaffold = (
  name: string,
  parent: string,
  template: ScaffoldTemplate,
): Promise<OperationSnapshot<Repository>> =>
  MOCK
    ? registerMockRepository(`${parent}/${name}`).then((repository) => ({
        id: crypto.randomUUID(), kind: 'scaffold_repository', state: 'succeeded', phase: 'complete',
        message: 'Repository created.', startedAtMs: Date.now(), lastProgressAtMs: Date.now(), result: repository,
      }))
    : invokeFinite<OperationSnapshot<Repository>>('start_scaffold', { name, parent, template });

export const startRegisterRepository = (path: string): Promise<OperationSnapshot<Repository>> =>
  MOCK
    ? registerMockRepository(path).then((repository) => ({
        id: crypto.randomUUID(), kind: 'register_repository', state: 'succeeded', phase: 'complete',
        message: 'Repository opened.', startedAtMs: Date.now(), lastProgressAtMs: Date.now(), result: repository,
      }))
    : invokeFinite<OperationSnapshot<Repository>>('start_register_repository', { path });

export const startCreateThreadWorktree = (repositoryId: string, title: string): Promise<OperationSnapshot<Thread>> =>
  MOCK
    ? createMockThreadWorktree(repositoryId, title).then((thread) => ({
        id: crypto.randomUUID(), kind: 'create_worktree', state: 'succeeded', phase: 'complete',
        message: 'Thread workspace created.', startedAtMs: Date.now(), lastProgressAtMs: Date.now(), result: thread,
      }))
    : invokeFinite<OperationSnapshot<Thread>>('start_create_worktree', { repository_id: repositoryId, title });

export const startArchiveThreadWorktree = (threadId: string): Promise<OperationSnapshot<{ threadId: string }>> =>
  MOCK
    ? archiveMockThreadWorktree(threadId).then(() => ({
        id: crypto.randomUUID(), kind: 'archive_worktree', state: 'succeeded', phase: 'complete',
        message: 'Thread workspace archived.', startedAtMs: Date.now(), lastProgressAtMs: Date.now(), result: { threadId },
      }))
    : invokeFinite<OperationSnapshot<{ threadId: string }>>('start_archive_worktree', { thread_id: threadId });

export const cancelOperation = (operationId: string): Promise<OperationSnapshot> =>
  MOCK ? Promise.resolve({ id: operationId, kind: 'clone_repository', state: 'cancelled', phase: 'cancelled', message: 'Cancelled.', startedAtMs: Date.now(), lastProgressAtMs: Date.now() }) : invokeFinite('cancel_operation', { operation_id: operationId });

export const getOperation = <T>(operationId: string): Promise<OperationSnapshot<T> | null> =>
  MOCK ? Promise.resolve(null) : invokeFinite('get_operation', { operation_id: operationId });

export async function waitForOperation<T>(
  accepted: OperationSnapshot<T>,
  onProgress?: (snapshot: OperationSnapshot<T>) => void,
): Promise<T> {
  if (accepted.state === 'succeeded' && accepted.result !== undefined) return accepted.result;
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let stops: UnlistenFn[] = [];
    const watchdog = window.setTimeout(() => finish(undefined, new Error('Exec stopped responding while tracking this operation.')), 31 * 60 * 1_000);
    const finish = (value?: T, error?: Error): void => {
      if (settled) return;
      settled = true;
      window.clearTimeout(watchdog);
      stops.forEach((stop) => stop());
      if (error) reject(error); else resolve(value as T);
    };
    const apply = (snapshot: OperationSnapshot): void => {
      if (snapshot.id !== accepted.id || settled) return;
      const typed = snapshot as OperationSnapshot<T>;
      onProgress?.(typed);
      if (typed.state === 'succeeded' && typed.result !== undefined) finish(typed.result);
      else if (['failed', 'cancelled', 'timed_out'].includes(typed.state)) {
        const error = new Error(
          errorMessage(typed.terminalError, "Couldn't complete this operation. Try again."),
        );
        error.name = typed.state;
        finish(undefined, error);
      }
    };
    void Promise.all([
      on(EVENTS.operationProgress, apply),
      on(EVENTS.operationTerminal, apply),
    ]).then((unlisten) => {
      stops = unlisten;
      void getOperation<T>(accepted.id).then(
        (current) => current && apply(current),
        (reason) => finish(undefined, new Error(errorMessage(reason))),
      );
    }, (reason) => finish(undefined, new Error(errorMessage(reason))));
  });
}

const createMockThreadWorktree = async (repositoryId: string, title: string): Promise<Thread> => {
  const workspace = await getMockWorkspace();
  const repository = workspace.repositories.find((item) => item.id === repositoryId);
  if (!repository) throw new Error('unknown repository');
  const existingIds = new Set(workspace.threads.map((t) => t.id));
  const alphabet = '0123456789abcdefghijklmnopqrstuvwxyz';
  let id: string;
  do {
    const slug = Array.from({ length: 5 }, () => alphabet[Math.floor(Math.random() * 36)]).join('');
    id = `wt-${slug}`;
  } while (existingIds.has(id));
  const now = Date.now();
  const thread: Thread = {
    id, repositoryId, title: title.trim() || 'Untitled', branch: id,
    worktreePath: `/mock/.exec-threads/${repositoryId}/${id}`,
    state: 'active',
    archiveCommit: null,
    archivedAt: null,
    lastActive: now,
    pinned: false, createdAt: now, updatedAt: now,
  };
  workspace.threads.unshift(thread);
  return thread;
};

const archiveMockThreadWorktree = async (threadId: string): Promise<void> => {
  const workspace = await getMockWorkspace();
  const now = Date.now();
  workspace.threads = workspace.threads.map((thread) =>
    thread.id === threadId
      ? { ...thread, state: 'archived', archiveCommit: 'mock-archive', archivedAt: now, updatedAt: now }
      : thread,
  );
};

export const getFileMetadata = async (path: string): Promise<FileMetadata> => {
  if (!MOCK) return invokeFinite<FileMetadata>('get_file_metadata', { path });
  const { SAMPLE_FILES } = await import('../console/workspace-model.js');
  const file = SAMPLE_FILES.find((item) => item.path === path);
  return { path, name: file?.name ?? 'File', size: file?.content?.length ?? 0, modifiedAt: Date.now(), language: file?.badge === 'ts' ? 'typescript' : 'plaintext', contentKind: 'text', mode: 'editable' };
};

export const readWorkspaceFile = async (path: string): Promise<FileContents> => {
  if (!MOCK) return invokeFinite<FileContents>('read_file', { path });
  const { SAMPLE_FILES } = await import('../console/workspace-model.js');
  const file = SAMPLE_FILES.find((item) => item.path === path);
  return { content: file?.content ?? '', language: file?.badge === 'ts' ? 'typescript' : 'plaintext', readOnly: false };
};

/**
 * Write a new Markdown document into the active native worktree.
 *
 * Called on the first save of a document, not when its tab is opened. Native
 * refuses a name that is already taken rather than replacing what is there.
 */
export const createMarkdownWorkspaceFile = async (
  threadId: string,
  title: string,
  content: string,
): Promise<FileMetadata> => {
  if (!MOCK) return invokeFinite<FileMetadata>('create_markdown_file', {
    thread_id: threadId,
    title,
    content,
  });
  const workspace = await getMockWorkspace();
  const thread = workspace.threads.find((item) => item.id === threadId);
  if (!thread) throw new Error('The active workspace is unavailable.');
  const name = title.toLowerCase().endsWith('.md') ? title : `${title}.md`;
  return {
    path: `${thread.worktreePath}/${name}`,
    name,
    size: content.length,
    modifiedAt: Date.now(),
    language: 'markdown',
    contentKind: 'text',
    mode: 'editable',
  };
};

/** Persist a Markdown document's visible title as its filename. */
export const renameMarkdownWorkspaceFile = (
  threadId: string,
  path: string,
  title: string,
): Promise<FileMetadata> => {
  if (!MOCK) return invokeFinite<FileMetadata>('rename_markdown_file', {
    thread_id: threadId,
    path,
    title,
  });
  const extension = path.match(/\.[^.]+$/)?.[0] ?? '.md';
  const name = title.endsWith(extension) ? title : `${title}${extension}`;
  return Promise.resolve({
    path: `${path.slice(0, path.length - path.split('/').at(-1)!.length)}${name}`,
    name,
    size: 0,
    modifiedAt: Date.now(),
    language: 'markdown',
    contentKind: 'text',
    mode: 'editable',
  });
};

/**
 * Put one Markdown document back to bytes a person already had.
 *
 * Separate from `writeWorkspaceFile` because a restore must succeed in the
 * states an ordinary save refuses: a document an agent deleted, replaced with a
 * link, or turned into something the editor will not open.
 */
export const restoreMarkdownWorkspaceFile = (
  threadId: string,
  path: string,
  content: string,
): Promise<FileMetadata> =>
  MOCK
    ? getFileMetadata(path)
    : invokeFinite<FileMetadata>('restore_markdown_file', {
      thread_id: threadId,
      path,
      content,
    });

export const readWorkspaceFileRange = (path: string, offset: number, maxBytes = 512 * 1024): Promise<FileChunk> =>
  MOCK ? Promise.resolve({ offset, nextOffset: offset, content: '', eof: true }) : invokeFinite('read_file_range', { path, offset, max_bytes: maxBytes });

export const searchLargeWorkspaceFile = (path: string, query: string, cursor = 0, limit = 50): Promise<FileSearchPage> =>
  MOCK ? Promise.resolve({ matches: [] }) : invokeFinite('search_large_file', { path, query, cursor, limit });

export const writeWorkspaceFile = (path: string, content: string, expectedModifiedAt?: number): Promise<FileMetadata> =>
  MOCK ? getFileMetadata(path) : invokeFinite('write_file', { path, content, expected_modified_at: expectedModifiedAt });

// --- documents ---------------------------------------------------------------
// Opening, reading and reopening PDFs, images and Office files in the center
// pane. See ui/console/editor/document/ and src-tauri/src/doc/.

/**
 * How the center pane should render a file. Decided in Rust, from bytes.
 *
 * Office documents are `unsupported` by decision. Rendering them faithfully
 * needs a full document layout engine, so Exec says so immediately and hands the
 * person to an application that already has one, rather than showing a spinner
 * that ends in an apology.
 */
export type DocumentViewerKind = 'pdf' | 'image' | 'unsupported';

/**
 * A recognised format, or an unrecognised one carrying its extension.
 *
 * The extension is present only on `unknown`, which is what lets a message say
 * ".xyz file" instead of inventing a description for something it did not
 * recognise.
 */
export interface DocumentFormat {
  kind:
    | 'pdf' | 'png' | 'jpeg' | 'gif' | 'webp' | 'bmp' | 'svg' | 'ico' | 'avif' | 'heic' | 'tiff'
    | 'word' | 'powerpoint' | 'excel' | 'openDocument'
    | 'legacyWord' | 'legacyPowerpoint' | 'legacyExcel'
    | 'accessDatabase' | 'keynote' | 'numbers' | 'pages' | 'archive' | 'unknown';
  extension?: string;
}

export interface DocumentSource {
  /**
   * Bearer token for `exec-doc://`. Unguessable, meaningless once released, and
   * the only way the webview can reach the file's bytes.
   */
  capabilityId: string;
  name: string;
  size: number;
  format: DocumentFormat;
  viewerKind: DocumentViewerKind;
  /**
   * The largest size this file's viewer accepts.
   *
   * Reported by the same code that enforces it, so the number a person is told
   * is provably the number that was applied. A limit written down twice is a
   * limit that will eventually be wrong in one of the two places.
   */
  sizeLimit: number;
}

/**
 * Opens a document for reading.
 *
 * The path is validated against the registered repository roots here and never
 * again, because after this there is no path: the returned capability is backed
 * by an already-open descriptor.
 */
export const openDocument = (path: string): Promise<DocumentSource> =>
  MOCK
    ? Promise.resolve({
      capabilityId: 'mock',
      name: path.split('/').pop() ?? 'Document',
      size: 0,
      format: { kind: 'unknown', extension: path.split('.').pop() ?? '' },
      viewerKind: 'unsupported' as const,
      sizeLimit: 0,
    })
    : invokeFinite('open_document', { path });

/** Closes a document. Idempotent, so teardown never has to check first. */
export const closeDocument = (capabilityId: string): Promise<void> =>
  MOCK ? mockCmd('close_document', { capabilityId }) : invokeFinite('close_document', { capability_id: capabilityId });

/** The URL a viewer reads bytes from. Carries no path by construction. */
export const documentUrl = (capabilityId: string): string => `exec-doc://${capabilityId}`;

export const revealWorkspacePath = (path: string): Promise<void> =>
  MOCK ? mockCmd('reveal_path', { path }) : invokeFinite('reveal_path', { path });

export const openWorkspacePathExternal = (path: string): Promise<void> =>
  MOCK ? mockCmd('open_path_external', { path }) : invokeFinite('open_path_external', { path });

export const getGitStatus = (worktreePath: string): Promise<ChangeEntry[]> =>
  MOCK
    ? Promise.resolve([{ path: 'constants.ts', status: 'M', additions: 1, deletions: 1 }])
    : invokeFinite<ChangeEntry[]>('git_status', gitStatusArgs(worktreePath));

export const getGitFileAtHead = (worktreePath: string, relPath: string): Promise<string | null> =>
  MOCK
    ? Promise.resolve("export const APP_NAME = 'Old Exec';\n")
    : invokeFinite<string | null>('git_file_head', gitFileAtHeadArgs(worktreePath, relPath));

export const getGitReviewStatus = (worktreePath: string, baseBranch: string): Promise<ChangeEntry[]> =>
  MOCK ? getGitStatus(worktreePath) : invokeFinite<ChangeEntry[]>('git_review_status', gitReviewStatusArgs(worktreePath, baseBranch));

export const getGitFileAtBase = (
  worktreePath: string,
  baseBranch: string,
  relPath: string,
): Promise<string | null> =>
  MOCK ? getGitFileAtHead(worktreePath, relPath) : invokeFinite<string | null>('git_file_base', gitFileAtBaseArgs(worktreePath, baseBranch, relPath));

// --- commands (window → core) ------------------------------------------------
// One camelCase function per snake_case Rust command. Argument keys are also
// snake_case, so every Rust handler must declare
// #[tauri::command(rename_all = "snake_case")] (tauri v2 defaults to camelCase).
// Long-running results come back as events. The immediate return only confirms
// whether the bounded Voice Input Host transport accepted the command.
export type VoiceInputAcceptance = 'accepted' | 'coalesced' | 'rejected';

const invokeVoiceInput = async (command: string, args?: Record<string, unknown>): Promise<void> => {
  if (MOCK) return mockCmd(command, args);
  const acceptance = await invokeFinite<VoiceInputAcceptance>(command, args);
  if (acceptance === 'rejected') {
    throw new Error('Exec couldn’t complete that action. Try again.');
  }
};

/** Start a session; `mode` is the summon gesture the hotkey layer resolved. */
export const wake = (mode: Mode): Promise<void> => invokeVoiceInput('wake', { mode });

/** Mode 1 second tap: commit the captured utterance and let the agent run. */
export const send = (): Promise<void> => invokeVoiceInput('send');

/** Abort the active turn and return to idle. */
export const cancel = (): Promise<void> => invokeVoiceInput('cancel');

/** Upgrade the current session to Mode 2 (locked, full-duplex). */
export const lockHandsfree = (): Promise<void> => invokeVoiceInput('lock_handsfree');

/** Finish the session and hide the overlay. */
export const endSession = (): Promise<void> => invokeVoiceInput('end_session');

/** Silence wake/summon for `mins` minutes (meetings, screen shares). */
export const snooze = (mins: number): Promise<void> =>
  MOCK ? mockCmd('snooze', { mins }) : invokeFinite('snooze', { mins });

/**
 * Open the Exec Console window on a route — one of the console's own route keys ('live' |
 * 'skills' | 'voice' | 'perms' | 'settings' | 'profile' | 'session:<id>',
 * see ui/console/main.tsx `navigate`). Core relays the route back to the console
 * webview as a `console:navigate` event.
 */
export const openExecConsole = (page: string): Promise<void> =>
  MOCK ? mockCmd('open_exec_console', { page }) : invokeFinite('open_exec_console', { page });

/** Open the Exec Console on a session route. Voice pill visibility is independent. */
export const expandSession = (sessionId: string): Promise<void> =>
  MOCK
    ? mockCmd('expand_session', { session_id: sessionId })
    : invokeFinite('expand_session', { session_id: sessionId });

/** Reverse Flow F: hide the console, bring back the resting pill (console sidebar
 *  button; the console's native ✕ takes the same path core-side). */
export const collapseToPill = (): Promise<void> =>
  MOCK ? mockCmd('collapse_to_pill') : invokeFinite('collapse_to_pill');

/** Bind voice capture to an already-created Harness Host conversation. */
export const bindVoiceConversation = (conversationId: string): Promise<void> =>
  invokeVoiceInput('bind_voice_conversation', { conversation_id: conversationId });

export const unbindVoiceConversation = (conversationId: string): Promise<void> =>
  invokeVoiceInput('unbind_voice_conversation', { conversation_id: conversationId });

/** Release microphone capture without affecting the Harness Host session. */
export const releaseVoiceInput = (): Promise<void> => invokeVoiceInput('release_voice_input');

/** Toggle the exec-audiod-owned microphone privacy gate. */
export const setVoiceMuted = (muted: boolean): Promise<void> =>
  invokeVoiceInput('set_voice_muted', { muted });

/** Retry the current voice connection while preserving the active conversation. */
export const retryVoice = (): Promise<void> => invokeVoiceInput('retry_voice');

/**
 * Ask core to resize the overlay window for a visual state. The view requests
 * (rather than resizing itself) so the native panel and the CSS transition
 * animate together instead of the window clipping mid-tween.
 */
export const resizeFor = (state: string): Promise<void> =>
  MOCK ? mockCmd('resize_for', { state }) : invokeFinite('resize_for', { state });

export type PermissionKind = 'accessibility' | 'screen_recording' | 'microphone';

const MOCK_PERMISSION_SNAPSHOT: PermissionSnapshot = {
  platform: 'unknown',
  accessibility: 'unknown',
  screenRecording: 'unknown',
  microphone: 'unknown',
};

/** A finite direct read for the Settings page's initial permission status. */
export const permissionStatus = (): Promise<PermissionSnapshot> =>
  MOCK ? Promise.resolve(MOCK_PERMISSION_SNAPSHOT) : invokeFinite('permission_status');

/**
 * Perform one person-requested setup action for a named macOS grant.
 * The native layer chooses the documented prompt or System Settings path.
 */
export const requestPermissionSetup = (permission: PermissionKind): Promise<PermissionSnapshot> =>
  // A macOS consent sheet is paced by the person, so this intentional exception
  // to finite IPC returns after the operating-system handoff, not a watchdog.
  MOCK
    ? Promise.resolve(MOCK_PERMISSION_SNAPSHOT)
    : invoke('request_permission_setup', { permission });

/** Open a trusted http(s) URL in the system browser. */
export const openExternalUrl = (url: string): Promise<void> =>
  MOCK
    ? (window.open(url, '_blank', 'noopener,noreferrer'), mockCmd('openUrl', { url }))
    : openUrl(url);

// --- initial-state pull (core → window, once on mount) --------------------------

/** What `get_state` returns: the current board plus any sticky error. */
export interface InitialState {
  /** Latest FSM snapshot, or null if nothing has been broadcast yet. */
  state: StateChangedPayload | null;
  /** Sticky error to paint (boot failure / fatal), or null. */
  error: ErrorPayload | null;
  /** Latest engine-boundary microphone privacy state. */
  muted: boolean;
}

/**
 * Pull the current state on mount. Tauri never replays events, and a fast
 * Voice Input Host boot failure fires its `error` + `state:changed` within milliseconds
 * — before a window's listeners register. Every window calls this once so a
 * missed broadcast (notably the boot-error face) is still painted.
 */
export const getState = (): Promise<InitialState> =>
  MOCK ? Promise.resolve({ state: devLastState(), error: null, muted: false }) : invokeFinite('get_state');

// --- window self-management -----------------------------------------------------

/**
 * Whether this window is in native fullscreen. Used by the top chrome to drop
 * the traffic-light clearance and left-align its controls once macOS hides the
 * lights in fullscreen. Safe in the dev harness (MOCK) where tauri is absent.
 */
export const isWindowFullscreen = (): Promise<boolean> =>
  MOCK ? Promise.resolve(false) : getCurrentWindow().isFullscreen();

/**
 * Subscribe to window resize (macOS fullscreen transitions fire a resize). The
 * handler should re-read isWindowFullscreen(). Returns tauri's unlisten fn.
 */
export const onWindowResized = (handler: () => void): Promise<UnlistenFn> =>
  MOCK ? Promise.resolve(() => {}) : getCurrentWindow().onResized(() => handler());

let lastToggleMaximizeTime = 0;

/**
 * Toggle the window maximized / restored state (e.g. on title bar double click/tap).
 * Debounced to prevent rapid double-toggle when multiple events fire in short order.
 */
export const toggleWindowMaximize = async (): Promise<void> => {
  const now = Date.now();
  if (now - lastToggleMaximizeTime < 350) return;
  lastToggleMaximizeTime = now;
  if (!MOCK) {
    try {
      await getCurrentWindow().toggleMaximize();
    } catch {
      // Ignore if window operation is not supported or refused
    }
  }
};

/**
 * Start dragging the window (e.g. on title bar single click drag).
 */
export const startWindowDragging = async (): Promise<void> => {
  if (!MOCK) {
    try {
      await getCurrentWindow().startDragging();
    } catch {
      // Ignore if drag cannot start
    }
  }
};

// --- PTY terminal commands -------------------------------------------------------

/**
 * Spawn a new interactive shell at `cwd` in a PTY sized to `cols` × `rows`.
 * Returns a numeric PTY id.  The shell immediately starts streaming output as
 * `pty-data-{id}` Tauri events (base64-encoded byte chunks).  Call
 * `onPtyData` to subscribe and `ptyClose` to clean up when the terminal
 * component unmounts.
 */
/** Native code admits this path only when it resolves inside the authenticated thread worktree. */
export const ptyCreate = (id: string, threadId: string, cwd: string, cols: number, rows: number): Promise<void> =>
  MOCK ? Promise.resolve() : invokeFinite('pty_create', { id, thread_id: threadId, cwd, cols, rows });

/**
 * Start one Terminal agent in the active repository thread.
 *
 * Note what this call cannot say: there is no `cwd`, `program`, `args`, `env`,
 * or shell parameter. The renderer names an agent by opaque id and native code
 * resolves everything else from data it owns. That asymmetry with `ptyCreate`
 * is the point, and it is why a Terminal agent cannot be turned into an
 * arbitrary local command by anything on this side of the boundary.
 */
export const ptyCreateAgent = (
  id: string,
  threadId: string,
  agentId: string,
  cols: number,
  rows: number,
  /**
   * A first message to start this agent with, for an agent that accepts one.
   *
   * Still not a command: native code owns which tokens carry it and refuses a
   * message it cannot place, so this remains an id plus text, never argv.
   */
  prompt: string | null = null,
): Promise<void> =>
  MOCK
    ? Promise.resolve()
    : invokeFinite('pty_create_agent', {
        id,
        thread_id: threadId,
        agent_id: agentId,
        cols,
        rows,
        prompt,
      });

/**
 * Reopen a previously discovered Terminal agent session.
 *
 * The ticket is minted by `agentSessionResume` after native code has resolved
 * the row, revalidated its file, and asked the Terminal agent catalog for a
 * program. Like {@link ptyCreateAgent}, this call carries no directory, no
 * program, and no arguments - and unlike it, not even an agent id, because the
 * ticket already names one.
 */
export const ptyCreateAgentSession = (
  id: string,
  ticketId: string,
  cols: number,
  rows: number,
): Promise<void> =>
  MOCK
    ? Promise.resolve()
    : invokeFinite('pty_create_agent_session', { id, ticket_id: ticketId, cols, rows });

/** Send raw input (keystrokes, paste, control sequences) to a PTY. */
export const ptyWrite = (id: string, data: string): Promise<void> =>
  MOCK ? Promise.resolve() : invokeFinite('pty_write', { id, data });

/**
 * Type a composed Agent sessions handover into a terminal agent.
 *
 * The renderer owns the timing and native code owns the text: the handover
 * names the location of somebody's prior session, so it is redeemed from a
 * single-use ticket here rather than carried through this layer. The submit key
 * stays with the caller, which re-checks the wire before pressing it.
 */
export const ptyWriteAgentPrompt = (id: string, ticketId: string): Promise<void> =>
  MOCK ? Promise.resolve() : invokeFinite('pty_write_agent_prompt', { id, ticket_id: ticketId });

/** Notify a PTY of a terminal resize so the shell reflows its output. */
export const ptyResize = (id: string, cols: number, rows: number): Promise<void> =>
  MOCK ? Promise.resolve() : invokeFinite('pty_resize', { id, cols, rows });

/** Kill the shell and release all PTY resources. */
export const ptyClose = (id: string): Promise<void> =>
  MOCK ? Promise.resolve() : invokeFinite('pty_close', { id });

/** Close every terminal owned by one worktree before its files are removed. */
export const ptyCloseThread = (threadId: string): Promise<void> =>
  MOCK ? Promise.resolve() : invokeFinite('pty_close_thread', { thread_id: threadId });

/**
 * Listen for raw output from a PTY.  The payload is a base64 string; decode
 * it to a Uint8Array before passing to xterm:
 *   `Uint8Array.from(atob(payload), c => c.charCodeAt(0))`
 * Returns an unlisten function — call it on teardown.
 */
export const onPtyData = (
  id: string,
  handler: (base64Chunk: string) => void,
): Promise<UnlistenFn> =>
  MOCK
    ? Promise.resolve(() => {})
    : listen<string>(`pty-data-${id}`, (e) => handler(e.payload));

export interface PtyExitPayload {
  id: string;
  reason: string;
}

/** Listen for PTY process exit/EOF. */
export const onPtyExit = (
  id: string,
  handler: (payload: PtyExitPayload) => void,
): Promise<UnlistenFn> =>
  MOCK
    ? Promise.resolve(() => {})
    : listen<PtyExitPayload>(`pty-exit-${id}`, (e) => handler(e.payload));

// --- Terminal agents -------------------------------------------------------

/**
 * Why an agent cannot be launched right now.
 *
 * These are native reason codes, not copy. `agent-readiness.ts` owns the single
 * exhaustive mapping to a sentence and a recovery action, so the same failure
 * cannot be described two different ways in two surfaces.
 */
export type AgentReason =
  | 'not_found'
  | 'not_executable'
  | 'timed_out'
  | 'non_zero_exit'
  | 'unsupported_platform'
  | 'definition_unavailable'
  | 'disabled'
  | 'not_verified'
  | 'invalid'
  | 'internal';

export type AgentReadiness =
  | 'ready'
  | 'not_installed'
  | 'needs_setup'
  | 'needs_sign_in'
  | 'unsupported_platform'
  | 'error';

export interface TerminalAgentDetail {
  /** Read-only display of how the agent starts. Never a shell command string. */
  startsAs: string;
  /** Whether native found a runnable program. */
  found: boolean;
  /**
   * File name of the resolved program, never its directory.
   *
   * Native deliberately withholds the full path: a resolved executable is
   * routinely under a home directory, and the renderer has no use for one.
   */
  location: string | null;
  /**
   * The program a person typed, for custom agents only.
   *
   * Their own input, echoed back so the editor can show it. `null` for curated
   * agents, whose program Exec discovered rather than being told.
   */
  program: string | null;
  launchArgs: string[];
  probeArgs: string[];
  /** Curated descriptors are compiled in and are not editable. */
  editable: boolean;
}

export interface TerminalAgentCatalogItem {
  id: string;
  experience: 'terminal';
  source: 'curated' | 'custom';
  displayName: string;
  description: string;
  icon: string;
  order: number;
  enabled: boolean;
  readiness: AgentReadiness;
  reason: AgentReason | null;
  version: string | null;
  installationUrl: string | null;
  /** True when a first message can be delivered by starting this agent with it. */
  acceptsLaunchPrompt: boolean;
  terminal: TerminalAgentDetail;
}

export interface TerminalAgentCatalog {
  /** Advances on every mutation, so a reader can invalidate without polling. */
  revision: number;
  items: TerminalAgentCatalogItem[];
}

export interface TerminalAgentDraft {
  label: string;
  description: string | null;
  program: string;
  /** Literal argv tokens. Never a command string; nothing splits these again. */
  launchArgs: string[];
  probeArgs: string[];
  enabled: boolean;
}

export interface TerminalAgentVerification {
  verified: boolean;
  version: string | null;
  reason: AgentReason | null;
}

/**
 * The Terminal agent catalog. Filesystem discovery only, so this is safe to
 * call when a menu opens: it never spawns a process and never waits on one.
 */
export const getTerminalAgentCatalog = (): Promise<TerminalAgentCatalog> =>
  MOCK
    ? Promise.resolve({ revision: 0, items: [] })
    : invokeFinite('terminal_agent_catalog', {});

/** Ask for background version probes. Completion arrives as a catalog event. */
export const refreshTerminalAgents = (): Promise<void> =>
  MOCK ? Promise.resolve() : invokeFinite('terminal_agent_refresh', {});

/** Optional preflight. Saving verifies on its own; this only reports early. */
export const testTerminalAgentDraft = (
  draft: TerminalAgentDraft,
): Promise<TerminalAgentVerification> =>
  MOCK
    ? Promise.resolve({ verified: true, version: null, reason: null })
    : invokeFinite('terminal_agent_test_draft', { draft });

/**
 * Create or update a custom agent. Verification happens inside this call, so a
 * rejected save has persisted nothing.
 */
export const saveTerminalAgent = (
  draft: TerminalAgentDraft,
  agentId?: string,
): Promise<string> =>
  MOCK
    ? Promise.resolve('terminal:custom:mock')
    : invokeFinite('terminal_agent_save', { agent_id: agentId ?? null, draft });

export const removeTerminalAgent = (agentId: string): Promise<void> =>
  MOCK ? Promise.resolve() : invokeFinite('terminal_agent_remove', { agent_id: agentId });

export const setTerminalAgentEnabled = (agentId: string, enabled: boolean): Promise<void> =>
  MOCK
    ? Promise.resolve()
    : invokeFinite('terminal_agent_set_enabled', { agent_id: agentId, enabled });

/** Point a curated agent at an explicit executable, or clear the override. */
export const setTerminalAgentExecutable = (
  agentId: string,
  path: string | null,
): Promise<void> =>
  MOCK
    ? Promise.resolve()
    : invokeFinite('terminal_agent_set_executable', { agent_id: agentId, path });

/** Fires when the catalog's content changed. Payload is the new revision. */
export const onTerminalAgentsChanged = (
  handler: (revision: number) => void,
): Promise<UnlistenFn> =>
  MOCK
    ? Promise.resolve(() => {})
    : listen<number>('terminal-agents-changed', (event) => handler(event.payload));

// --- memory console commands (feature spec T14 / T15) -------------------------------

/** Ask execm to search memory. Results arrive as a `memory:result` event. */
export const memorySearch = (query: string, kind?: string): Promise<void> =>
  invokeVoiceInput('memory_search', { query, kind });

export const memoryGet = (id: string): Promise<void> =>
  invokeVoiceInput('memory_get', { id });

export const memoryList = (
  filters?: Record<string, unknown>,
  limit?: number,
  cursor?: string,
): Promise<void> => invokeVoiceInput('memory_list', { filters, limit, cursor });

export const memoryCreate = (
  node: Record<string, unknown>,
  edges?: Record<string, unknown>[],
): Promise<void> => invokeVoiceInput('memory_create', { node, edges });

export const memoryUpdate = (id: string, patch: Record<string, unknown>): Promise<void> =>
  invokeVoiceInput('memory_update', { id, patch });

export const memoryDelete = (id: string): Promise<void> =>
  invokeVoiceInput('memory_delete', { id });

export const memoryPin = (id: string, pinned: boolean): Promise<void> =>
  invokeVoiceInput('memory_pin', { id, pinned });

/** Forget one memory node by id. A `memory:changed` event follows on success. */
export const memoryForget = (id: string): Promise<void> =>
  invokeVoiceInput('memory_forget', { id });

/** Request execm resource stats. Results arrive as a `memory:stats` event. */
export const memoryGetStats = (): Promise<void> => invokeVoiceInput('memory_get_stats');

// --- cloud organizations (Workspaces) ---------------------------------------
//
// React never calls the Go API directly. Every one of these goes through a
// finite Tauri command into the one bounded Rust cloud client, which owns the
// bearer token, the deadlines, and the safe error mapping. The client deadline
// here (45 s) deliberately sits above the Rust bound (20 s), which sits above
// the Go route bound (15 s), so a healthy slow request is never reported as a
// host failure.
//
// In browser mock mode there is no cloud, so bootstrap reports the recoverable
// unavailable state rather than pretending a Workspace exists.

const cloudUnavailable = (): Promise<never> =>
  Promise.reject({
    code: 'cloud_unavailable',
    message: "Couldn't load your workspace. Try again.",
    retryable: true,
    suggestedAction: { kind: 'retry', label: 'Try again' },
  } satisfies ServiceError);

export const organizationBootstrap = (): Promise<OrganizationBootstrap> =>
  MOCK ? cloudUnavailable() : invokeFinite('organization_bootstrap');

export const organizationCreate = (
  name: string,
  idempotencyKey: string,
): Promise<CreateOrganizationResult> =>
  MOCK ? cloudUnavailable() : invokeFinite('organization_create', { name, idempotency_key: idempotencyKey });

export const organizationGet = (organizationId: string): Promise<{ organization: OrganizationSummary }> =>
  MOCK ? cloudUnavailable() : invokeFinite('organization_get', { organization_id: organizationId });

/**
 * Rename a Workspace.
 *
 * A `reconciling` operation with no organization means the provider outcome is
 * unknown. The caller must report that state rather than claiming the rename
 * saved, and must never resubmit.
 */
export const organizationUpdate = (
  organizationId: string,
  name: string,
  idempotencyKey: string,
): Promise<{ organization?: OrganizationSummary; operation: OrganizationOperation }> =>
  MOCK ? cloudUnavailable() : invokeFinite('organization_update', {
    organization_id: organizationId, name, idempotency_key: idempotencyKey,
  });

export const organizationArchive = (organizationId: string): Promise<{ organization: OrganizationSummary }> =>
  MOCK ? cloudUnavailable() : invokeFinite('organization_archive', { organization_id: organizationId });

// --- cadence plans ----------------------------------------------------------
//
// Same layering as organizations: React -> finite Tauri command -> bounded Rust
// cloud client -> Go API. Content truth is disk; these read the org-scoped
// index. In browser mock mode there is no cloud, so reads report the
// recoverable unavailable state rather than fabricating a plan.

export const planList = (
  organizationId: string,
  options?: { repositoryId?: string; status?: string; cursor?: string; limit?: number },
): Promise<PlanListPage> =>
  MOCK ? cloudUnavailable() : invokeFinite('plan_list', {
    organization_id: organizationId,
    repository_id: options?.repositoryId ?? null,
    status: options?.status ?? null,
    cursor: options?.cursor ?? null,
    limit: options?.limit ?? null,
  });

export const planGet = (organizationId: string, planId: string): Promise<PlanDetail> =>
  MOCK ? cloudUnavailable() : invokeFinite('plan_get', {
    organization_id: organizationId, plan_id: planId,
  });

export const planCreate = (
  organizationId: string,
  input: CreatePlanInput,
): Promise<{ plan: RemotePlan }> =>
  MOCK ? cloudUnavailable() : invokeFinite('plan_create', {
    organization_id: organizationId,
    id: input.id,
    title: input.title,
    slug: input.slug,
    canonical_remote: input.canonicalRemote,
    repository_origin: input.repositoryOrigin,
    repository_name: input.repositoryName,
    branch: input.branch,
    base_commit: input.baseCommit,
  });

/**
 * Record a comment, or a reply to one. `parentCommentId` is the only thing that
 * distinguishes the two, and the API refuses a reply to a reply.
 */
export const planAddComment = (
  organizationId: string, planId: string, commentId: string, planRevisionId: string,
  parentCommentId: string | null, anchorSection: string, anchorSelection: string,
  body: string, idempotencyKey: string,
): Promise<PlanDetail> => invokeFinite('plan_add_comment', {
  organization_id: organizationId, plan_id: planId, comment_id: commentId,
  plan_revision_id: planRevisionId, parent_comment_id: parentCommentId,
  anchor_section: anchorSection, anchor_selection: anchorSelection,
  body, idempotency_key: idempotencyKey,
});

/** Resolve or reopen one thread. Replies have no state of their own. */
export const planSetCommentState = (
  organizationId: string, planId: string, commentId: string,
  state: CommentState, idempotencyKey: string,
): Promise<PlanDetail> => invokeFinite('plan_set_comment_state', {
  organization_id: organizationId, plan_id: planId, comment_id: commentId,
  state, idempotency_key: idempotencyKey,
});

export const planSetPriority = (
  organizationId: string, planId: string, priority: PlanPriority, expectedVersion: number, idempotencyKey: string,
): Promise<PlanDetail> => invokeFinite('plan_set_priority', {
  organization_id: organizationId, plan_id: planId, priority, expected_version: expectedVersion, idempotency_key: idempotencyKey,
});

export const planStartAIReview = (
  organizationId: string,
  planId: string,
  runId: string,
  planRevisionId: string,
  harnessId: string,
  modelId: string,
  idempotencyKey: string,
): Promise<PlanDetail> => invokeFinite('plan_start_ai_review', {
  organization_id: organizationId,
  plan_id: planId,
  run_id: runId,
  plan_revision_id: planRevisionId,
  harness_id: harnessId,
  model_id: modelId,
  idempotency_key: idempotencyKey,
});

export type StorageUsage = {
  totalBytes: number;
};

export const getStorageUsage = (): Promise<StorageUsage> =>
  MOCK ? Promise.resolve({ totalBytes: 0 }) : invokeFinite('storage_usage');

export const reclaimStorage = (): Promise<StorageUsage> =>
  MOCK ? Promise.resolve({ totalBytes: 0 }) : invokeFinite('storage_reclaim');

// --- .exec disk projector + ingest ------------------------------------------
//
// These are local commands that own disk truth and then call the cloud to index.
// exec_publish writes the immutable revision + atomic pointer BEFORE indexing;
// exec_reindex retries indexing idempotently; exec_ingest rescans the mutable
// progress area and settles id-keyed task transitions.

export const execReadPlan = (
  planId: string,
): Promise<WorkingPlanReadResult> =>
  MOCK ? cloudUnavailable() : invokeFinite('exec_read_plan', {
    plan_id: planId,
  });

export const execWritePlan = (
  planId: string,
  body: string,
  expectedDigest: string | null,
): Promise<WorkingPlanWriteResult> =>
  MOCK ? cloudUnavailable() : invokeFinite('exec_write_plan', {
    plan_id: planId,
    body,
    expected_digest: expectedDigest,
  });

/**
 * Write the generated `notes.md` beside a plan, or remove it when `body` is
 * empty. The projection is built in the renderer; this only moves bytes.
 */
export const execWritePlanNotes = (
  slug: string,
  worktreePath: string,
  body: string,
): Promise<void> =>
  MOCK ? cloudUnavailable() : invokeFinite('exec_write_plan_notes', {
    slug,
    worktree_path: worktreePath,
    body,
  });

/** Materialize a revision-keyed, isolated implementation snapshot. */
export const execMaterializePlanImplementationSnapshot = (
  planId: string,
  slug: string,
  planRevisionId: string,
  worktreePath: string,
  body: string,
): Promise<void> =>
  MOCK ? cloudUnavailable() : invokeFinite('exec_materialize_plan_implementation_snapshot', {
    plan_id: planId,
    slug,
    plan_revision_id: planRevisionId,
    worktree_path: worktreePath,
    body,
  });

export interface PlanWorktreeBindingRecord {
  planId: string;
  slug?: string | null;
  threadId: string;
  worktreePath: string;
}

export interface PlanImplementationWorktreeRecord {
  planId: string;
  threadId: string;
  worktreePath: string;
  confirmedPlanRevisionId: string;
}

export const execBindPlanWorktree = (
  planId: string,
  threadId: string,
  worktreePath: string,
): Promise<PlanWorktreeBindingRecord> =>
  MOCK ? cloudUnavailable() : invokeFinite('exec_bind_plan_worktree', {
    plan_id: planId,
    thread_id: threadId,
    worktree_path: worktreePath,
  });

export const execGetPlanImplementationWorktree = (
  planId: string,
): Promise<PlanImplementationWorktreeRecord | null> =>
  MOCK ? Promise.resolve(null) : invokeFinite('exec_get_plan_implementation_worktree', {
    plan_id: planId,
  });

export const execClaimPlanImplementationWorktree = (
  planId: string,
  threadId: string,
  confirmedPlanRevisionId: string,
): Promise<PlanImplementationWorktreeRecord> =>
  MOCK ? cloudUnavailable() : invokeFinite('exec_claim_plan_implementation_worktree', {
    plan_id: planId,
    thread_id: threadId,
    confirmed_plan_revision_id: confirmedPlanRevisionId,
  });

export interface PlanBaseDrift {
  plannedCommit: string;
  currentCommit: string;
}

export const execPlanBaseDrift = (planId: string): Promise<PlanBaseDrift | null> =>
  MOCK ? Promise.resolve(null) : invokeFinite('exec_plan_base_drift', { plan_id: planId });

/** Clear an implementation claim only after its workspace is no longer active. */
export const execReleaseUnusablePlanImplementationWorktree = (planId: string): Promise<boolean> =>
  MOCK ? Promise.resolve(false) : invokeFinite('exec_release_unusable_plan_implementation_worktree', {
    plan_id: planId,
  });

export const execListPlanWorktreeBindings = (): Promise<PlanWorktreeBindingRecord[]> =>
  MOCK ? Promise.resolve([]) : invokeFinite('exec_list_plan_worktree_bindings');

/** A plan directory checked out in an active repository worktree. */
export interface WorktreePlan {
  threadId: string;
  worktreePath: string;
  slug: string;
  /** Present only when the checkout carries a revision manifest. */
  planId: string | null;
}

export const execScanWorktreePlans = (): Promise<WorktreePlan[]> =>
  MOCK ? Promise.resolve([]) : invokeFinite('exec_scan_worktree_plans');

export const execRecoverPlanWorktreeBindings = (): Promise<PlanWorktreeBindingRecord[]> =>
  MOCK ? Promise.resolve([]) : invokeFinite('exec_recover_plan_worktree_bindings');

export const execPlanContentDrift = (
  slug: string,
  worktreePath: string,
): Promise<PlanContentDriftResult> =>
  MOCK ? Promise.resolve({ confirmed: false, contentDrift: false }) : invokeFinite('exec_plan_content_drift', {
    slug,
    worktree_path: worktreePath,
  });

export const execPlanGitPropagation = (
  slug: string,
  worktreePath: string,
): Promise<PlanGitPropagationObservation> =>
  MOCK
    ? Promise.resolve({
        confirmedBlob: '',
        observedHeadCommit: null,
        committedHere: false,
        shared: false,
        state: 'not_committed',
      })
    : invokeFinite('exec_plan_git_propagation', {
        slug,
        worktree_path: worktreePath,
    });

export const execPrepareAIReview = (
  slug: string,
  runId: string,
  worktreePath: string,
): Promise<AIReviewPreparation> => invokeFinite('exec_prepare_ai_review', {
  slug,
  run_id: runId,
  worktree_path: worktreePath,
});

export const execIngestAIReview = (
  organizationId: string,
  planId: string,
  slug: string,
  runId: string,
  worktreePath: string,
  harnessId: string,
  modelId: string,
  planRevisionId: string,
  planDigest: string,
): Promise<PlanDetail> => invokeFinite('exec_ingest_ai_review', {
  organization_id: organizationId,
  plan_id: planId,
  slug,
  run_id: runId,
  worktree_path: worktreePath,
  harness_id: harnessId,
  model_id: modelId,
  plan_revision_id: planRevisionId,
  plan_digest: planDigest,
});

/**
 * AI review lifecycle, owned entirely by the native coordinator.
 *
 * The renderer submits and projects. It holds no review timer, creates no
 * review session, and decides no review outcome, so navigating away from a
 * plan - or unmounting the whole surface - cannot orphan an admitted review.
 */
export interface ReviewerSelection {
  runId: string;
  harnessId: string;
  modelId: string;
}

export interface ReviewOperationStatus {
  operationId: string;
  batchId: string;
  phase: 'requested' | 'preparing' | 'admitted' | 'failed';
  /** True once the phase is an answer, so a poller knows when to stop. */
  settled: boolean;
  reasonCode: string | null;
}

/**
 * Admit one review submission. Resolves as soon as native has durably claimed
 * the admission, which is before any provider work has started, so this promise
 * is an acknowledgement rather than a result.
 */
export const reviewStartPlanBatch = (request: {
  operationId: string;
  batchId: string;
  organizationId: string;
  planId: string;
  slug: string;
  worktreePath: string;
  planRevisionId: string;
  reviewers: ReviewerSelection[];
}): Promise<{ operationId: string }> => invokeFinite('review_start_plan_batch', {
  operation_id: request.operationId,
  batch_id: request.batchId,
  organization_id: request.organizationId,
  plan_id: request.planId,
  slug: request.slug,
  worktree_path: request.worktreePath,
  plan_revision_id: request.planRevisionId,
  reviewers: request.reviewers,
});

export interface WorkspaceReviewRun {
  id: string;
  batchId: string;
  harnessId: string;
  modelId: string;
  reviewerOrder: number;
  commentLimit: number;
  state: 'queued' | 'running' | 'succeeded' | 'failed' | 'stopped';
  reasonCode: string | null;
  startedAt: number | null;
  completedAt: number | null;
}

/**
 * One workspace submission against one captured Git tree.
 *
 * `state` and `completedAt` are derived from the runs, never stored. Staleness
 * is likewise derived: it is `treeOid` compared with whatever the worktree is
 * saved at right now, so a stored answer could never go out of date silently.
 */
export interface WorkspaceReviewBatch {
  id: string;
  threadId: string;
  repositoryId: string;
  baseCommit: string;
  headCommit: string;
  treeOid: string;
  changedFileCount: number;
  createdAt: number;
  state: 'running' | 'completed';
  completedAt: number | null;
  runs: WorkspaceReviewRun[];
}

/** One immutable finding. Title and body are bounded plain text. */
export interface WorkspaceReviewComment {
  id: string;
  runId: string;
  path: string | null;
  startLine: number | null;
  endLine: number | null;
  severity: 'low' | 'med' | 'high';
  title: string;
  body: string;
  harnessId: string;
  modelId: string;
}

/**
 * Source reconstructed from the immutable Git tree a reviewer actually read.
 *
 * `unavailable` is a successful answer for a finding without a file anchor or
 * whose retained Git objects can no longer produce a text diff. Consumers must
 * preserve the comment rather than inventing a live-file comparison.
 */
export type WorkspaceReviewFindingView =
  | {
    kind: 'diff';
    change: ChangeEntry;
    original: string;
    modified: string;
    language: string;
    currentTreeOid: string | null;
  }
  | {
    kind: 'unavailable';
    currentTreeOid: string | null;
  };

/**
 * Admit one workspace review against the worktree this thread owns.
 *
 * `secretsAcknowledged` answers a refusal, it does not pre-empt one. Native
 * checks the captured range - which includes committed branch work a worktree
 * listing does not show - and refuses until the person has been shown what
 * matched and said to continue.
 */
export const reviewStartWorkspaceBatch = (request: {
  operationId: string;
  batchId: string;
  threadId: string;
  reviewers: ReviewerSelection[];
  secretsAcknowledged: boolean;
}): Promise<{ operationId: string }> => invokeFinite('review_start_workspace_batch', {
  operation_id: request.operationId,
  batch_id: request.batchId,
  thread_id: request.threadId,
  reviewers: request.reviewers,
  secrets_acknowledged: request.secretsAcknowledged,
});

/**
 * Workspace source-disclosure approvals, owned by native.
 *
 * Consent is a gate on admission rather than renderer state, so these read and
 * write the same durable facts the coordinator checks. A surface that skipped
 * them would simply be refused.
 */
export const reviewConsentedProviders = (): Promise<string[]> =>
  MOCK ? Promise.resolve([]) : invokeFinite('review_consented_providers', {});

export const reviewGrantProviderConsent = (harnessId: string): Promise<void> =>
  invokeFinite('review_grant_provider_consent', { harness_id: harnessId });

export const reviewRevokeProviderConsent = (): Promise<void> =>
  invokeFinite('review_revoke_provider_consent', {});

/**
 * Which of these paths look like credentials, according to the list admission
 * enforces. Asked so the warning can be shown before a submission rather than
 * after a refusal.
 */
export const reviewSecretShapedPaths = (paths: readonly string[]): Promise<string[]> =>
  MOCK ? Promise.resolve([]) : invokeFinite('review_secret_shaped_paths', { paths });

export const reviewListWorkspaceBatches = (threadId: string): Promise<WorkspaceReviewBatch[]> =>
  MOCK ? Promise.resolve([]) : invokeFinite('review_list_workspace_batches', { thread_id: threadId });

export const reviewWorkspaceComments = (batchId: string): Promise<WorkspaceReviewComment[]> =>
  MOCK ? Promise.resolve([]) : invokeFinite('review_workspace_comments', { batch_id: batchId });

/**
 * Resolve one finding to the source tree it reviewed. The native boundary owns
 * account authorization and Git object lookup, so the renderer never turns a
 * model-provided path into a filesystem read.
 */
export const reviewWorkspaceFindingView = (
  batchId: string,
  commentId: string,
): Promise<WorkspaceReviewFindingView> =>
  MOCK
    ? Promise.resolve({ kind: 'unavailable', currentTreeOid: null })
    : invokeFinite('review_workspace_finding_view', {
      batch_id: batchId,
      comment_id: commentId,
    });

/**
 * The Git tree the worktree is saved at right now.
 *
 * Comparing this with a batch's `treeOid` is the whole of staleness. Null means
 * the answer is unknown - an unborn repository, or a worktree that has gone
 * away - which is treated as "not current" rather than guessed at.
 */
export const reviewCurrentTree = (threadId: string): Promise<string | null> =>
  MOCK ? Promise.resolve(null) : invokeFinite('review_current_tree', { thread_id: threadId });

/** Read an admission's durable state, for a caller that missed its event. */
export const reviewOperationStatus = (
  operationId: string,
): Promise<ReviewOperationStatus | null> =>
  invokeFinite('review_operation_status', { operation_id: operationId });

/** Stop one unfinished reviewer. Its peers' accepted comments are untouched. */
export const reviewStopRun = (runId: string): Promise<void> =>
  invokeFinite('review_stop_run', { run_id: runId });

/** Stop every unfinished reviewer in one submission. */
export const reviewStopBatch = (batchId: string): Promise<void> =>
  invokeFinite('review_stop_batch', { batch_id: batchId });

/** Answer everything a previous application process left open. */
export const reviewReconcile = (): Promise<void> => invokeFinite('review_reconcile', {});

export interface ReviewChanged {
  scope: 'plan' | 'workspace';
  scopeId: string;
  batchId: string;
  runId: string | null;
  phase: 'admitted' | 'failed' | 'running' | 'settled';
}

/**
 * Bounded projection-change notice. It carries identifiers and state only:
 * comment bodies are read through the authenticated projection, so an event can
 * never become a second, unvalidated copy of review output.
 */
export const onReviewChanged = (handler: (change: ReviewChanged) => void): Promise<UnlistenFn> =>
  MOCK ? Promise.resolve(() => {}) : listen<ReviewChanged>('review:changed', (event) => handler(event.payload));

export const execReadAIProposal = (
  slug: string,
  proposalId: string,
  worktreePath: string,
): Promise<{ body: string }> => invokeFinite('exec_read_ai_proposal', {
  slug,
  proposal_id: proposalId,
  worktree_path: worktreePath,
});

export const execPublish = (
  organizationId: string,
  planId: string,
  repositoryId: string,
  expectedWorkingDigest: string,
  documents: PublishDocumentInput[],
  subPlans: PublishSubPlanInput[],
): Promise<PublishResult> =>
  MOCK ? cloudUnavailable() : invokeFinite('exec_publish', {
    organization_id: organizationId,
    plan_id: planId,
    repository_id: repositoryId,
    expected_working_digest: expectedWorkingDigest,
    documents: documents.map((doc) => ({
      logical_path: doc.logicalPath,
      kind: doc.kind,
      exec_task_id: doc.execTaskId ?? null,
      body: doc.body,
    })),
    sub_plans: subPlans.map((sub) => ({
      exec_task_id: sub.execTaskId,
      title: sub.title,
      position: sub.position,
      kind: sub.kind,
    })),
  });

export const execReindex = (
  organizationId: string,
  planId: string,
): Promise<PublishResult> =>
  MOCK ? cloudUnavailable() : invokeFinite('exec_reindex', {
    organization_id: organizationId, plan_id: planId,
  });

export const execIngest = (
  organizationId: string,
  planId: string,
  slug: string,
  worktreePath: string,
): Promise<IngestResult> =>
  MOCK ? cloudUnavailable() : invokeFinite('exec_ingest', {
    organization_id: organizationId, plan_id: planId, slug, worktree_path: worktreePath,
  });

/** Open a plan run: clear any previous declaration so a reused worktree cannot
 *  attribute the last agent's task to a fresh one. */
export const execPrepareCurrentTask = (
  slug: string,
  worktreePath: string,
): Promise<void> =>
  MOCK ? Promise.resolve() : invokeFinite('exec_prepare_current_task', {
    slug, worktree_path: worktreePath,
  });

/** Read what the agent declared it is working on. Absence is normal and is not
 *  an error: it means the agent has not chosen a task yet. */
export const execReadCurrentTask = (
  slug: string,
  worktreePath: string,
): Promise<CurrentTaskRead> =>
  MOCK ? Promise.resolve({ declaration: null, reason: null }) : invokeFinite('exec_read_current_task', {
    slug, worktree_path: worktreePath,
  });

export const organizationMembersList = (
  organizationId: string,
  cursor?: string,
  limit?: number,
): Promise<OrganizationMembersPage> =>
  MOCK ? cloudUnavailable() : invokeFinite('organization_members_list', {
    organization_id: organizationId, cursor: cursor ?? null, limit: limit ?? null,
  });

export const organizationMemberUpdate = (
  organizationId: string,
  userId: string,
  role: OrganizationRole,
  idempotencyKey: string,
): Promise<{ operation: OrganizationOperation }> =>
  MOCK ? cloudUnavailable() : invokeFinite('organization_member_update', {
    organization_id: organizationId, user_id: userId, role, idempotency_key: idempotencyKey,
  });

export const organizationMemberRemove = (
  organizationId: string,
  userId: string,
  idempotencyKey: string,
): Promise<{ operation: OrganizationOperation }> =>
  MOCK ? cloudUnavailable() : invokeFinite('organization_member_remove', {
    organization_id: organizationId, user_id: userId, idempotency_key: idempotencyKey,
  });

export const organizationInvitationsList = (
  organizationId: string,
  status?: OrganizationInvitation['status'],
  cursor?: string,
  limit?: number,
): Promise<OrganizationInvitationsPage> =>
  MOCK ? cloudUnavailable() : invokeFinite('organization_invitations_list', {
    organization_id: organizationId, status: status ?? null, cursor: cursor ?? null, limit: limit ?? null,
  });

export const organizationInvite = (
  organizationId: string,
  emails: string[],
  role: OrganizationRole,
  idempotencyKey: string,
): Promise<InviteResponse> =>
  MOCK ? cloudUnavailable() : invokeFinite('organization_invite', {
    organization_id: organizationId, emails, role, idempotency_key: idempotencyKey,
  });

export const organizationInvitationRevoke = (
  organizationId: string,
  invitationId: string,
  idempotencyKey: string,
): Promise<{ operation: OrganizationOperation }> =>
  MOCK ? cloudUnavailable() : invokeFinite('organization_invitation_revoke', {
    organization_id: organizationId, invitation_id: invitationId, idempotency_key: idempotencyKey,
  });

export const organizationMutationGet = (
  operationId: string,
): Promise<{ operation: OrganizationOperation; organization?: OrganizationSummary }> =>
  MOCK ? cloudUnavailable() : invokeFinite('organization_mutation_get', { operation_id: operationId });

// --- Loops -----------------------------------------------------------------
//
// Every Loop command is local: the computer that owns a Loop decides when it runs,
// so none of these wait on the network and none of them fail when it is absent.
// The organization's copy is published in the background and read separately by
// the team view.

/**
 * Browser-only Loop fixtures.
 *
 * They exist so the Loops surfaces can be reviewed at real density - long
 * names, a Run that needs a person, a paused Loop, a waiting queue - without a
 * native store. Native builds never reach them: `MOCK` is false whenever the
 * Tauri runtime is present, and `import.meta.env.DEV` is false in the shipped
 * bundle, so the whole branch is eliminated from it.
 */
function mockLoops(): LoopView[] {
  const now = Date.now();
  const hour = 3_600_000;
  const base = {
    organizationId: 'org_dev',
    maxRunSeconds: 7200,
    version: 1,
    createdAtMs: now - 96 * hour,
    updatedAtMs: now - hour,
    latestDecision: null,
    syncState: 'synced' as const,
  };
  const run = (overrides: Partial<LoopRun>): LoopRun => ({
    id: 'run_dev_1',
    loopId: 'loop_dev_1',
    projectId: 'repository-1',
    triggerKind: 'schedule',
    status: 'ready',
    scheduledForMs: now - hour,
    version: 1,
    definitionVersion: 1,
    name: 'Dependency drift',
    maxRunSeconds: 7200,
    deadlineAtMs: now + hour,
    startedAtMs: now - hour,
    terminalAtMs: null,
    reasonCode: null,
    createdAtMs: now - hour,
    updatedAtMs: now - hour,
    ...overrides,
  });
  return [
    {
      ...base,
      id: 'loop_dev_1',
      projectId: 'repository-1',
      projectName: 'Exec',
      name: 'Dependency drift',
      objective:
        'Check every direct dependency for a newer release, summarise what changed, and flag anything with a breaking note.',
      type: 'scheduled',
      state: 'enabled',
      schedule: { localTime: '01:00', weekdays: 0b111_1111, timezone: 'Asia/Calcutta' },
      nextDueAtMs: now + 9 * hour,
      latestRun: run({}),
    },
    {
      ...base,
      id: 'loop_dev_2',
      projectId: 'repository-1',
      projectName: 'Exec',
      name: 'Flaky test sweep',
      objective: 'Run the desktop suite three times and report every test that did not agree with itself.',
      type: 'scheduled',
      state: 'enabled',
      schedule: { localTime: '09:30', weekdays: 0b001_1111, timezone: 'Asia/Calcutta' },
      nextDueAtMs: now + 20 * hour,
      latestRun: run({
        id: 'run_dev_2',
        loopId: 'loop_dev_2',
        name: 'Flaky test sweep',
        status: 'queued',
        reasonCode: 'project_at_capacity',
      }),
    },
    {
      ...base,
      id: 'loop_dev_3',
      projectId: 'repository-2',
      projectName: 'execd',
      name: 'Audio callback budget audit',
      objective: 'Measure worst-case time spent in the render callback and report anything over budget.',
      type: 'goal',
      state: 'enabled',
      schedule: null,
      nextDueAtMs: null,
      latestRun: run({
        id: 'run_dev_3',
        loopId: 'loop_dev_3',
        projectId: 'repository-2',
        name: 'Audio callback budget audit',
        status: 'blocked',
        reasonCode: 'workspace_repair_required',
        triggerKind: 'run_now',
      }),
    },
    {
      ...base,
      id: 'loop_dev_4',
      projectId: 'repository-2',
      projectName: 'execd',
      name: 'Weekly release notes',
      objective: 'Collect merged work since the last tag and draft the release notes.',
      type: 'scheduled',
      state: 'paused',
      schedule: { localTime: '17:00', weekdays: 0b000_0100, timezone: 'Asia/Calcutta' },
      nextDueAtMs: null,
      latestRun: null,
    },
  ];
}

export const loopList = (): Promise<LoopView[]> =>
  MOCK ? Promise.resolve(mockLoops()) : invokeFinite('exec_list_loops');

export const loopGet = (loopId: string): Promise<LoopView> =>
  invokeFinite('exec_get_loop', { loop_id: loopId });

export const loopCreate = (definition: LoopDefinitionInput): Promise<LoopView> =>
  invokeFinite('exec_create_loop', { definition });

/** `expectedVersion` is refused if it is stale, so two windows cannot silently
 *  overwrite each other's edit. */
export const loopUpdate = (
  loopId: string,
  expectedVersion: number,
  definition: LoopDefinitionInput,
  state?: LoopState,
): Promise<LoopView> =>
  invokeFinite('exec_update_loop', {
    loop_id: loopId,
    expected_version: expectedVersion,
    definition,
    state: state ?? null,
  });

export const loopDelete = (loopId: string, expectedVersion: number): Promise<void> =>
  invokeFinite('exec_delete_loop', { loop_id: loopId, expected_version: expectedVersion });

/**
 * One page of a Loop's Runs, newest first.
 *
 * `after` is the last Run already held, not an offset: history grows at the
 * top, so an offset page would skip or repeat rows whenever a Run is admitted
 * while somebody is reading.
 */
export const loopRunList = (
  loopId: string,
  limit?: number,
  after?: { createdAtMs: number; id: string } | null,
): Promise<LoopRun[]> =>
  MOCK
    ? Promise.resolve(
        after
          ? []
          : mockLoops()
              .filter((loop) => loop.id === loopId)
              .flatMap((loop) => (loop.latestRun ? [loop.latestRun] : [])),
      )
    : invokeFinite('exec_list_loop_runs', {
        loop_id: loopId,
        limit: limit ?? null,
        after_created_at_ms: after?.createdAtMs ?? null,
        after_run_id: after?.id ?? null,
      });

/** `requestId` makes a retried click return the Run it already created rather
 *  than starting a second one. */
export const loopRunStart = (loopId: string, requestId: string): Promise<StartRunOutcome> =>
  invokeFinite('exec_start_loop_run', { loop_id: loopId, request_id: requestId });

export const loopRunStop = (runId: string, expectedVersion: number): Promise<LoopRun> =>
  invokeFinite('exec_stop_loop_run', { run_id: runId, expected_version: expectedVersion });

export const loopRunRetry = (runId: string, expectedVersion: number): Promise<LoopRun> =>
  invokeFinite('exec_retry_loop_run', { run_id: runId, expected_version: expectedVersion });

export const loopSyncRetry = (target: 'loop' | 'run', targetId: string): Promise<void> =>
  invokeFinite('exec_retry_loop_sync', { target, target_id: targetId });

export const loopRunLocation = (runId: string): Promise<RunLocation> =>
  invokeFinite('exec_open_loop_run', { run_id: runId });

/**
 * A Run's report.
 *
 * The report is a file in the repository under `.exec/loops`, so it is read from
 * the Run's own worktree when this computer produced it, and from the Project
 * checkout once it has been committed and pulled. Reading happens natively, so
 * the renderer never handles a path and can only ask for this Run's own report.
 */
export const loopRunReport = (
  projectId: string,
  loopId: string,
  runId: string,
): Promise<ReportRead> =>
  invokeFinite('exec_read_loop_run_report', {
    project_id: projectId,
    loop_id: loopId,
    run_id: runId,
  });

/**
 * Mark one Run as seen.
 *
 * This never rewrites what happened: the Run keeps its status and its reason.
 * What it records is that somebody looked, which is the only honest way for a
 * problem to leave the list.
 */
export const loopAttentionAcknowledge = (runId: string): Promise<void> =>
  MOCK ? Promise.resolve() : invokeFinite('exec_acknowledge_loop_attention', { run_id: runId });

/** Whether the background work behind Loops is keeping up. */
export const loopDiagnostics = (): Promise<LoopDiagnostics> =>
  MOCK
    ? Promise.resolve({
        subsystems: [],
        waitingDepth: 0,
        executingDepth: 0,
        projectsAtCapacity: 0,
        oldestWaitingAgeMs: null,
        outboxDepth: 0,
      })
    : invokeFinite('exec_loop_diagnostics');

// --- Orchestration ---------------------------------------------------------
//
// Delegation is a quiet capability of a Managed chat. Every command resolves
// the acting account and the affected worktree natively; the renderer supplies
// ids and intent only. After any change the native side emits
// `exec://orchestration-changed` and the renderer re-fetches its narrow
// snapshot rather than trusting an event payload.

/** The run for one worktree, or null when it has no active delegation. */
export const orchestrationGetThread = (threadId: string): Promise<RunView | null> =>
  MOCK ? Promise.resolve(null) : invokeFinite('orchestration_get_thread', { thread_id: threadId });

/** Every worktree with active or unacknowledged delegation, for the sidebar. */
export const orchestrationListActive = (): Promise<RunView[]> =>
  MOCK ? Promise.resolve([]) : invokeFinite('orchestration_list_active');

/** The coding agents each worktree has used, so its sidebar card can show them
 *  before any delegation happens. */
export const orchestrationThreadAgents = (): Promise<Array<{ threadId: string; harnessIds: string[] }>> =>
  MOCK ? Promise.resolve([]) : invokeFinite('orchestration_thread_agents');

/** Start a worker. Creating its conversation can enter the Host, so it runs
 *  under the composed harness deadline rather than the local-command one. */
export const orchestrationStartWorker = (input: {
  parentConversationId: string;
  threadId: string;
  roleId: string;
  task: string;
  title?: string;
  candidatePosition?: number;
}): Promise<StartedWorker> =>
  invokeHarness('orchestration_start_worker', {
    parent_conversation_id: input.parentConversationId,
    thread_id: input.threadId,
    role_id: input.roleId,
    task: input.task,
    title: input.title ?? null,
    candidate_position: input.candidatePosition ?? null,
  });

/** Start a terminal worker: a supervised, app-owned agent process in the shared
 *  worktree, watched in a terminal tab. Resolving its launch can enter the Host,
 *  so it runs under the composed harness deadline. */
export const orchestrationStartTerminalWorker = (input: {
  parentConversationId: string;
  threadId: string;
  roleId: string;
  task: string;
  title?: string;
  candidatePosition?: number;
}): Promise<StartedWorker> =>
  invokeHarness('orchestration_start_terminal_worker', {
    parent_conversation_id: input.parentConversationId,
    thread_id: input.threadId,
    role_id: input.roleId,
    task: input.task,
    title: input.title ?? null,
    candidate_position: input.candidatePosition ?? null,
  });

export const orchestrationRetryWorker = (
  workerId: string,
  candidatePosition: number,
): Promise<StartedWorker> =>
  invokeHarness('orchestration_retry_worker', {
    worker_id: workerId,
    candidate_position: candidatePosition,
  });

/** Start a one-off worker from an inline role. Nothing about the role is stored;
 *  the worker does the work and ends. Read-only by construction. */
export const orchestrationStartEphemeralWorker = (input: {
  parentConversationId: string;
  threadId: string;
  name: string;
  instructions: string;
  harnessId: string;
  modelId?: string | null;
  task: string;
}): Promise<StartedWorker> =>
  invokeHarness('orchestration_start_ephemeral_worker', {
    parent_conversation_id: input.parentConversationId,
    thread_id: input.threadId,
    name: input.name,
    instructions: input.instructions,
    harness_id: input.harnessId,
    model_id: input.modelId ?? null,
    task: input.task,
  });

export const orchestrationStopWorker = (workerId: string): Promise<void> =>
  invokeHarness('orchestration_stop_worker', { worker_id: workerId });

export const orchestrationSendWorkerMessage = (
  workerId: string,
  text: string,
): Promise<void> =>
  invokeHarness('orchestration_send_worker_message', { worker_id: workerId, text });

export const orchestrationAcknowledgeRun = (
  runId: string,
  threadId: string,
): Promise<boolean> =>
  invokeFinite('orchestration_acknowledge_run', { run_id: runId, thread_id: threadId });

export const orchestrationRecordPlanDecision = (input: {
  runId: string;
  threadId: string;
  planId?: string | null;
  decision: 'confirmed' | 'skipped';
  decidedBy: 'parent' | 'user';
  skipReason?: string | null;
}): Promise<void> =>
  invokeFinite('orchestration_record_plan_decision', {
    run_id: input.runId,
    thread_id: input.threadId,
    plan_id: input.planId ?? null,
    decision: input.decision,
    decided_by: input.decidedBy,
    skip_reason: input.skipReason ?? null,
  });

export const orchestrationGetSettings = (): Promise<OrchestrationSettings> =>
  invokeFinite('orchestration_get_settings');

export const orchestrationUpdateSettings = (
  settings: OrchestrationSettings,
): Promise<OrchestrationSettings> =>
  invokeFinite('orchestration_update_settings', { settings });

/** The worker roles Exec ships with. Always available, even offline. */
export const orchestrationBuiltinRoles = (): Promise<Role[]> =>
  invokeFinite('orchestration_builtin_roles');

/** The organization's own worker roles. Empty with no workspace or offline. */
export const orchestrationListRoles = (): Promise<Role[]> =>
  invokeFinite('orchestration_list_roles');

/** Models a managed agent has been seen using, for the role editor's picker. */
export const orchestrationKnownModels = (
  harnessId: string,
): Promise<Array<{ modelId: string; displayName: string }>> =>
  invokeFinite('orchestration_known_models', { harness_id: harnessId });

export const orchestrationSaveRole = (role: RoleInput): Promise<Role> =>
  invokeFinite('orchestration_save_role', { role });

export const orchestrationDeleteRole = (roleId: string): Promise<void> =>
  invokeFinite('orchestration_delete_role', { role_id: roleId });

// User-authored skills are organization state, so these round-trip to the API.
export const orchestrationListSkills = (): Promise<Skill[]> =>
  invokeFinite('orchestration_list_skills');

export const orchestrationSaveSkill = (skill: SkillInput): Promise<Skill> =>
  invokeFinite('orchestration_save_skill', { skill });

export const orchestrationDeleteSkill = (skillId: string): Promise<void> =>
  invokeFinite('orchestration_delete_skill', { skill_id: skillId });

/** Publish one authored skill to this computer's compatible agent locations. */
export const orchestrationPublishSkill = (skillId: string): Promise<SkillInstallation[]> =>
  invokeFinite('orchestration_publish_skill', { skill_id: skillId });

// Built-in product skills: install status is a machine fact, the body is a
// bundled constant.
export const orchestrationSkillStatus = (): Promise<SkillInstallation[]> =>
  invokeFinite('orchestration_skill_status');

/** The plain SKILL.md body of a built-in product skill, for the read-only viewer. */
export const orchestrationReadSkill = (name: string): Promise<string> =>
  invokeFinite('orchestration_read_skill', { name });

export const orchestrationInstallSkills = (): Promise<SkillInstallation[]> =>
  invokeFinite('orchestration_install_skills');

// --- Notifications ---------------------------------------------------------
//
// One inbox for every producer. The renderer reconciles the sources whose truth
// it owns - the cloud plan index, read by the window that reads it - and reads
// the same list every other surface reads.

/** One page of the inbox. The cursor is both halves or neither. */
export const notificationList = (
  filter: InboxFilter,
  after?: { occurredAtMs: number; id: string },
): Promise<Notification[]> =>
  MOCK
    ? Promise.resolve([])
    : invokeFinite('exec_list_notifications', {
        filter: filter.kind,
        source: filter.kind === 'source' ? filter.source : null,
        after_occurred_at_ms: after?.occurredAtMs ?? null,
        after_id: after?.id ?? null,
      });

/** The badge and the per-source rail counts, in one round trip. */
export const notificationSummary = (): Promise<NotificationSummary> =>
  MOCK
    ? Promise.resolve({ unread: 0, openBySource: {} })
    : invokeFinite('exec_notification_summary');

/** Mark rows read. No ids means everything, which is what opening the inbox does. */
export const notificationsMarkRead = (ids: string[] = []): Promise<void> =>
  MOCK ? Promise.resolve() : invokeFinite('exec_mark_notifications_read', { ids });

export const notificationDismiss = (id: string): Promise<void> =>
  MOCK ? Promise.resolve() : invokeFinite('exec_dismiss_notification', { id });

/**
 * State every condition currently open for one source.
 *
 * Only call this having actually read the source. An empty list means "nothing
 * is open", which closes rows; calling it because a read failed would clear a
 * workspace's alerts on a network blip.
 */
export const notificationsReconcile = (
  source: string,
  open: OpenCondition[],
): Promise<void> =>
  MOCK ? Promise.resolve() : invokeFinite('exec_reconcile_notifications', { source, open });

/** One condition a producer reports as open right now. */
export interface OpenCondition {
  kind: string;
  subjectId: string;
  subjectKind: string;
  groupKey?: string | null;
  projectId?: string | null;
  reasonCode?: string | null;
  /** Ids, counts, and the subject's own name. Never prose. */
  params: Record<string, unknown>;
  itemCount?: number;
  occurredAtMs?: number;
}

/** Run-backed workspaces the Project tree may show. Already bounded natively. */
export const loopWorkspaceList = (): Promise<LoopWorkspaceEntry[]> =>
  MOCK ? Promise.resolve([]) : invokeFinite('exec_list_loop_workspaces');

/**
 * The organization's copy of a Loop, for reading a Loop that runs on somebody
 * else's computer. Read-only by construction: there is no command here that could ask
 * another machine to do anything.
 */
export const cloudLoopList = (
  organizationId: string,
  projectId?: string,
): Promise<unknown> =>
  MOCK ? cloudUnavailable() : invokeFinite('cloud_loop_list', {
    organization_id: organizationId,
    project_id: projectId ?? null,
    cursor: null,
    limit: null,
  });

export const cloudLoopRuns = (
  organizationId: string,
  loopId: string,
): Promise<unknown> =>
  MOCK ? cloudUnavailable() : invokeFinite('cloud_loop_runs', {
    organization_id: organizationId, loop_id: loopId, cursor: null, limit: null,
  });
