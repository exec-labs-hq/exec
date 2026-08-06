/**
 * Typed helpers over the Tauri bridge — the only place windows touch @tauri-apps/api.
 * Why: keeps `any` out of the protocol seam; every listener and command call is
 * checked against events.ts, so contract drift fails at compile time.
 * How it fits: React components/roots (ui/{overlay,console,auth}/*.tsx)
 * → the ui/shared/react hooks (useCoreEvent/useAppState/usePerms) → these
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
  SessionReadyResult,
} from '../../../../packages/core/src/harness-host/protocol.js';
import type { OperationSnapshot } from './operations.js';
import {
  gitFileAtBaseArgs,
  gitFileAtHeadArgs,
  gitReviewStatusArgs,
  gitStatusArgs,
} from './ipc-contracts.js';
import { callFinite, FINITE_COMMAND_TIMEOUT_MS } from './finite-call.js';
import {
  EVENTS,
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

export interface HarnessConversationSnapshot {
  binding: HarnessConversationBinding;
  items: HarnessLedgerItem[];
}

/** The vendor-native inventory returned by the Rust-owned Harness Host. */
export interface HarnessInventory {
  op: 'inventory.refresh';
  items: HarnessInventoryItem[];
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
const MOCK =
  import.meta.env.DEV &&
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

export const syncClerkSession = ({ token, expiresAt, user }: {
  token: string;
  expiresAt: number;
  user: PublicUser;
}): Promise<void> => MOCK
  ? Promise.resolve()
  : invokeFinite('sync_clerk_session', { token, expires_at: expiresAt, user });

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

export interface RepositoryDefaults {
  repositoriesRoot: string;
}

/** The Rust host resolves this path so the WebView never guesses a platform home directory. */
export const getRepositoryDefaults = (): Promise<RepositoryDefaults> =>
  MOCK
    ? Promise.resolve({ repositoriesRoot: '/mock/exec/repositories' })
    : invokeFinite<RepositoryDefaults>('get_repository_defaults');

/** List durable Harness Host conversations for one worktree. */
export const listHarnessConversations = (threadId: string): Promise<HarnessConversationBinding[]> =>
  MOCK
    ? Promise.resolve([])
    : invokeFinite<{ conversations: HarnessConversationBinding[] }>('harness_thread_conversations', { thread_id: threadId })
        .then(({ conversations }) => conversations);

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
    : invokeFinite<HarnessInventory>('harness_inventory', harnessId ? { harness_id: harnessId } : undefined);

/** Persist a validated executable override, restart the managed host, and return fresh inventory. */
export const setHarnessExecutablePath = (
  harnessId: string,
  targetId: string,
  executablePath?: string | null,
): Promise<HarnessInventory> =>
  MOCK
    ? Promise.resolve({ op: 'inventory.refresh', items: [] })
    : invokeFinite<HarnessInventory>('harness_set_executable_path', {
      harness_id: harnessId,
      target_id: targetId,
      executable_path: executablePath ?? null,
    });

/** Open an adapter-declared local configuration file, never a renderer path. */
export const openHarnessConfiguration = (harnessId: string, targetId: string): Promise<void> =>
  MOCK
    ? mockCmd('harness_open_configuration', { harnessId, targetId })
    : invokeFinite('harness_open_configuration', { harness_id: harnessId, target_id: targetId });

/** Store a harness-specific API key in the OS keychain and return fresh inventory. */
export const setHarnessApiKey = (
  harnessId: string,
  targetId: string,
  apiKey?: string | null,
): Promise<HarnessInventory> =>
  MOCK
    ? Promise.resolve({ op: 'inventory.refresh', items: [] })
    : invokeFinite<HarnessInventory>('harness_set_api_key', {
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

/** Subscribe to validated native harness events for the active conversation. */
export const onHarnessEvent = (handler: (event: HarnessEventEnvelope) => void): Promise<UnlistenFn> =>
  MOCK ? Promise.resolve(() => {}) : listen<HarnessEventEnvelope>('harness:event', (event) => handler(event.payload));

/** Reload one conversation after the native event stream reported a gap. */
export const onHarnessResynchronise = (handler: (conversationId: string) => void): Promise<UnlistenFn> =>
  MOCK ? Promise.resolve(() => {}) : listen<string>('harness:resynchronise', (event) => handler(event.payload));

export const createHarnessSession = (
  threadId: string,
  harnessId: string,
  modelId?: string | null,
): Promise<SessionReadyResult> =>
  MOCK
    ? Promise.reject(new Error('Coding agents are unavailable in the browser preview.'))
    : invokeFinite('harness_session_create', { thread_id: threadId, harness_id: harnessId, model_id: modelId ?? null });

export const resumeHarnessSession = (conversationId: string): Promise<SessionReadyResult> =>
  MOCK
    ? Promise.reject(new Error('Coding agents are unavailable in the browser preview.'))
    : invokeFinite('harness_session_resume', { conversation_id: conversationId });

export const sendHarnessText = (conversationId: string, text: string): Promise<AcknowledgedResult> =>
  MOCK
    ? Promise.reject(new Error('Coding agents are unavailable in the browser preview.'))
    : invokeFinite('harness_session_send', { conversation_id: conversationId, text });

/** Cooperatively stop the active native turn without closing its chat. */
export const interruptHarnessSession = (conversationId: string): Promise<AcknowledgedResult> =>
  MOCK
    ? Promise.reject(new Error('Coding agents are unavailable in the browser preview.'))
    : invokeFinite('harness_session_interrupt', { conversation_id: conversationId });

/** Close a native chat and release its adapter-side resources. */
export const closeHarnessSession = (conversationId: string): Promise<AcknowledgedResult> =>
  MOCK
    ? Promise.resolve({ op: 'acknowledged' })
    : invokeFinite('harness_session_close', { conversation_id: conversationId });

export const invokeHarnessCommand = (
  conversationId: string,
  commandId: string,
  commandSlash: string,
  argumentText?: string | null,
): Promise<AcknowledgedResult> =>
  MOCK
    ? Promise.reject(new Error('Coding agents are unavailable in the browser preview.'))
    : invokeFinite('harness_session_invoke_command', {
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
    : invokeFinite('harness_session_respond', {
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
        const error = new Error(typed.terminalError?.message ?? typed.message);
        error.name = typed.state;
        finish(undefined, error);
      }
    };
    void Promise.all([
      on(EVENTS.operationProgress, apply),
      on(EVENTS.operationTerminal, apply),
    ]).then((unlisten) => {
      stops = unlisten;
      void getOperation<T>(accepted.id).then((current) => current && apply(current), (reason) => finish(undefined, new Error(String(reason))));
    }, (reason) => finish(undefined, new Error(String(reason))));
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

export const readWorkspaceFileRange = (path: string, offset: number, maxBytes = 512 * 1024): Promise<FileChunk> =>
  MOCK ? Promise.resolve({ offset, nextOffset: offset, content: '', eof: true }) : invokeFinite('read_file_range', { path, offset, max_bytes: maxBytes });

export const searchLargeWorkspaceFile = (path: string, query: string, cursor = 0, limit = 50): Promise<FileSearchPage> =>
  MOCK ? Promise.resolve({ matches: [] }) : invokeFinite('search_large_file', { path, query, cursor, limit });

export const writeWorkspaceFile = (path: string, content: string, expectedModifiedAt?: number): Promise<FileMetadata> =>
  MOCK ? getFileMetadata(path) : invokeFinite('write_file', { path, content, expected_modified_at: expectedModifiedAt });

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

/** Toggle the execd-owned microphone privacy gate. */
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

/**
 * Open System Settings on the Privacy pane for one macOS grant so the user
 * lands on the exact switch. `perm` is 'mic' | 'accessibility' | 'screen'.
 * The OS never lets an app flip the switch itself — the perms:changed rows
 * confirm the grant live once the user does it.
 */
export const openPermission = (perm: 'mic' | 'accessibility' | 'screen'): Promise<void> =>
  // Interactive native permission prompt: user-paced, so intentionally unbounded.
  MOCK ? mockCmd('open_permission', { perm }) : invoke('open_permission', { perm });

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

// --- PTY terminal commands -------------------------------------------------------

/**
 * Spawn a new interactive shell at `cwd` in a PTY sized to `cols` × `rows`.
 * Returns a numeric PTY id.  The shell immediately starts streaming output as
 * `pty-data-{id}` Tauri events (base64-encoded byte chunks).  Call
 * `onPtyData` to subscribe and `ptyClose` to clean up when the terminal
 * component unmounts.
 */
/** Rust derives cwd from the authenticated thread record. The WebView never supplies a terminal path. */
export const ptyCreate = (id: string, threadId: string, cols: number, rows: number): Promise<void> =>
  MOCK ? Promise.resolve() : invokeFinite('pty_create', { id, thread_id: threadId, cols, rows });

/** Send raw input (keystrokes, paste, control sequences) to a PTY. */
export const ptyWrite = (id: string, data: string): Promise<void> =>
  MOCK ? Promise.resolve() : invokeFinite('pty_write', { id, data });

/** Notify a PTY of a terminal resize so the shell reflows its output. */
export const ptyResize = (id: string, cols: number, rows: number): Promise<void> =>
  MOCK ? Promise.resolve() : invokeFinite('pty_resize', { id, cols, rows });

/** Kill the shell and release all PTY resources. */
export const ptyClose = (id: string): Promise<void> =>
  MOCK ? Promise.resolve() : invokeFinite('pty_close', { id });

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
