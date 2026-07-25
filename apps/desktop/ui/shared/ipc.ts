/**
 * Typed helpers over the Tauri bridge — the only place windows touch @tauri-apps/api.
 * Why: keeps `any` out of the protocol seam; every listener and command call is
 * checked against events.ts, so contract drift fails at compile time.
 * How it fits: React components/roots (ui/{overlay,hub,toast,onboarding}/*.tsx)
 * → the ui/shared/react hooks (useCoreEvent/useAppState/usePerms) → these
 * wrappers → tauri invoke/listen → Rust core. Only the hooks layer calls
 * `on()`; components call the command wrappers directly.
 */
import { invoke } from '@tauri-apps/api/core';
import { emit, listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { devLastState, devOn } from './dev-bus.js';
import type { ChangeEntry, FileChunk, FileContents, FileMetadata, FileNode, FileSearchPage, Project, Thread, Workspace } from '../hub/workspace-model.js';
import type { OperationSnapshot } from './operations.js';
import { callFinite, FINITE_COMMAND_TIMEOUT_MS } from './finite-call.js';
import {
  EVENTS,
  type AuthView,
  type PublicUser,
  type ErrorPayload,
  type ServiceHealthPayload,
  type EventPayloadMap,
  type Mode,
  type StateChangedPayload,
} from './events.js';

export interface ConversationSummary {
  id: string;
  threadId: string;
  title: string;
  createdAt: number;
  updatedAt: number;
}

export interface StoredMessage {
  id: string;
  turnId: number | null;
  seq: number;
  role: 'user' | 'assistant' | 'system';
  content: string;
  createdAt: number;
}

export interface ConversationHistory {
  conversation: ConversationSummary;
  messages: StoredMessage[];
  toolCalls: Array<Record<string, unknown>>;
  toolResults: Array<Record<string, unknown>>;
  events: Array<Record<string, unknown>>;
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
 * hub:ready ack — the one event a window *emits* (everything else it only
 * hears). Flow F's zero-audio-gap rule (report §9): the core shows the hub
 * first and collapses the pill ONLY after this ack, so at no frame is neither
 * face visible mid-session. Payload is EmptyPayload — the name is the message.
 */
export const emitHubReady = (): Promise<void> =>
  MOCK ? mockCmd('emitHubReady') : emit(EVENTS.hubReady, {});

// --- native authentication ----------------------------------------------------

const MOCK_ME: PublicUser = {
  id: '00000000-0000-0000-0000-000000000000',
  email: 'abdul@tunehq.ai',
  email_verified: true,
  display_name: 'A Maajith',
  given_name: 'A',
  family_name: 'Maajith',
  avatar_url: '',
  locale: 'en-US',
};
const MOCK_AUTH: AuthView = {
  phase: 'signed_in',
  reason: 'none',
  user: MOCK_ME,
  message: null,
};
export const getAuthState = (): Promise<AuthView> =>
  MOCK ? Promise.resolve(MOCK_AUTH) : invokeFinite<AuthView>('get_auth_state');
/** Interactive OAuth: deliberately NOT watchdogged — it waits on a human in a
 *  browser. The auth state machine owns its own expiry. */
export const startGoogleAuth = (): Promise<void> =>
  MOCK ? mockCmd('start_google_auth') : invoke('start_google_auth');
export const logoutAuth = (): Promise<void> =>
  MOCK ? mockCmd('logout') : invokeFinite('logout');
/** Fetch the authoritative profile from the API (GET /v1/me). Also refreshes
 *  the cached user so a subsequent auth:changed carries the same data. */
export const fetchMe = (): Promise<PublicUser> =>
  MOCK ? Promise.resolve(MOCK_ME) : invokeFinite<PublicUser>('fetch_me');
export const onAuthChanged = (handler: (view: AuthView) => void): Promise<UnlistenFn> =>
  on(EVENTS.authChanged, handler);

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

// --- persisted project/thread workspaces --------------------------------------

let mockWorkspace: Workspace | undefined;
const getMockWorkspace = async (): Promise<Workspace> => {
  if (!mockWorkspace) {
    const { SAMPLE_WORKSPACE } = await import('../hub/workspace-model.js');
    mockWorkspace = structuredClone(SAMPLE_WORKSPACE);
  }
  return mockWorkspace;
};

/** Hydrates the rail from Rust-owned SQLite. For example, a native restart
 * returns the same project paths and thread worktree pointers as the last run. */
export const loadWorkspace = (): Promise<Workspace> =>
  MOCK ? getMockWorkspace() : invokeFinite<Workspace>('load_workspace');

export const listConversations = (threadId: string): Promise<ConversationSummary[]> =>
  MOCK ? Promise.resolve([]) : invokeFinite('list_conversations', { thread_id: threadId });

export const loadConversation = (conversationId: string): Promise<ConversationHistory | null> =>
  MOCK ? Promise.resolve(null) : invokeFinite('load_conversation', { conversation_id: conversationId });

export const deleteProject = (projectId: string): Promise<void> =>
  MOCK ? Promise.resolve() : invokeFinite('delete_project', { project_id: projectId });

export const deleteConversation = (conversationId: string): Promise<void> =>
  MOCK ? Promise.resolve() : invokeFinite('delete_conversation', { conversation_id: conversationId });

export const pickFolder = (title?: string): Promise<string | null> =>
  // Interactive native dialog: no wall-clock deadline, because the user may take
  // arbitrarily long to choose. The host settles the promise on both selection
  // and cancellation, which is what prevents the original hang.
  MOCK ? Promise.resolve('/mock/projects') : invoke<string | null>('pick_folder', { title });

export const readDirectory = async (path: string): Promise<FileNode[]> => {
  if (!MOCK) return invokeFinite<FileNode[]>('read_dir', { path });
  const { SAMPLE_FILES } = await import('../hub/workspace-model.js');
  return structuredClone(SAMPLE_FILES);
};

const registerMockProject = async (path: string): Promise<Project> => {
  const workspace = await getMockWorkspace();
  const existing = workspace.projects.find((project) => project.path === path);
  if (existing) return existing;
  const now = Date.now();
  const project: Project = {
    id: crypto.randomUUID(), name: path.split('/').filter(Boolean).at(-1) ?? 'Project', path,
    baseBranch: 'main', origin: 'local', color: 'var(--color-act)', createdAt: now, updatedAt: now,
  };
  workspace.projects.unshift(project);
  return project;
};

export const startClone = (url: string, location: string): Promise<OperationSnapshot<Project>> =>
  MOCK
    ? registerMockProject(`${location}/${url.replace(/\/$/, '').split('/').at(-1)?.replace(/\.git$/, '') ?? 'repo'}`).then((project) => ({
        id: crypto.randomUUID(), kind: 'clone_repository', state: 'succeeded', phase: 'complete',
        message: 'Repository cloned.', startedAtMs: Date.now(), lastProgressAtMs: Date.now(), result: project,
      }))
    : invokeFinite<OperationSnapshot<Project>>('start_clone', { url, location });

export type ScaffoldTemplate = 'empty' | 'nextjs' | 'fastapi';
export const startScaffold = (
  name: string,
  parent: string,
  template: ScaffoldTemplate,
): Promise<OperationSnapshot<Project>> =>
  MOCK
    ? registerMockProject(`${parent}/${name}`).then((project) => ({
        id: crypto.randomUUID(), kind: 'scaffold_project', state: 'succeeded', phase: 'complete',
        message: 'Project created.', startedAtMs: Date.now(), lastProgressAtMs: Date.now(), result: project,
      }))
    : invokeFinite<OperationSnapshot<Project>>('start_scaffold', { name, parent, template });

export const startRegisterProject = (path: string): Promise<OperationSnapshot<Project>> =>
  MOCK
    ? registerMockProject(path).then((project) => ({
        id: crypto.randomUUID(), kind: 'register_project', state: 'succeeded', phase: 'complete',
        message: 'Project opened.', startedAtMs: Date.now(), lastProgressAtMs: Date.now(), result: project,
      }))
    : invokeFinite<OperationSnapshot<Project>>('start_register_project', { path });

export const startCreateThreadWorktree = (projectId: string, title: string): Promise<OperationSnapshot<Thread>> =>
  MOCK
    ? createMockThreadWorktree(projectId, title).then((thread) => ({
        id: crypto.randomUUID(), kind: 'create_worktree', state: 'succeeded', phase: 'complete',
        message: 'Thread workspace created.', startedAtMs: Date.now(), lastProgressAtMs: Date.now(), result: thread,
      }))
    : invokeFinite<OperationSnapshot<Thread>>('start_create_worktree', { project_id: projectId, title });

export const startRemoveThreadWorktree = (threadId: string): Promise<OperationSnapshot<{ threadId: string }>> =>
  MOCK
    ? removeMockThreadWorktree(threadId).then(() => ({
        id: crypto.randomUUID(), kind: 'remove_worktree', state: 'succeeded', phase: 'complete',
        message: 'Thread workspace removed.', startedAtMs: Date.now(), lastProgressAtMs: Date.now(), result: { threadId },
      }))
    : invokeFinite<OperationSnapshot<{ threadId: string }>>('start_remove_worktree', { thread_id: threadId });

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

const createMockThreadWorktree = async (projectId: string, title: string): Promise<Thread> => {
  const workspace = await getMockWorkspace();
  const project = workspace.projects.find((item) => item.id === projectId);
  if (!project) throw new Error('unknown project');
  const id = crypto.randomUUID();
  const now = Date.now();
  const thread: Thread = {
    id, projectId, title: title.trim() || 'Untitled', branch: `vox/thread/${id}`,
    worktreePath: `/mock/.vox-threads/${projectId}/${id}`, lastActive: now,
    pinned: false, createdAt: now, updatedAt: now,
  };
  workspace.threads.unshift(thread);
  return thread;
};

const removeMockThreadWorktree = async (threadId: string): Promise<void> => {
  const workspace = await getMockWorkspace();
  workspace.threads = workspace.threads.filter((thread) => thread.id !== threadId);
};

export const getFileMetadata = async (path: string): Promise<FileMetadata> => {
  if (!MOCK) return invokeFinite<FileMetadata>('get_file_metadata', { path });
  const { SAMPLE_FILES } = await import('../hub/workspace-model.js');
  const file = SAMPLE_FILES.find((item) => item.path === path);
  return { path, name: file?.name ?? 'File', size: file?.content?.length ?? 0, modifiedAt: Date.now(), language: file?.badge === 'ts' ? 'typescript' : 'plaintext', contentKind: 'text', mode: 'editable' };
};

export const readWorkspaceFile = async (path: string): Promise<FileContents> => {
  if (!MOCK) return invokeFinite<FileContents>('read_file', { path });
  const { SAMPLE_FILES } = await import('../hub/workspace-model.js');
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
    : invokeFinite<ChangeEntry[]>('git_status', { worktreePath });

export const getGitFileAtHead = (worktreePath: string, relPath: string): Promise<string | null> =>
  MOCK
    ? Promise.resolve("export const APP_NAME = 'Old Exec';\n")
    : invokeFinite<string | null>('git_file_head', { worktreePath, relPath });

export const getGitReviewStatus = (worktreePath: string, baseBranch: string): Promise<ChangeEntry[]> =>
  MOCK ? getGitStatus(worktreePath) : invokeFinite<ChangeEntry[]>('git_review_status', { worktreePath, baseBranch });

export const getGitFileAtBase = (
  worktreePath: string,
  baseBranch: string,
  relPath: string,
): Promise<string | null> =>
  MOCK ? getGitFileAtHead(worktreePath, relPath) : invokeFinite<string | null>('git_file_base', { worktreePath, baseBranch, relPath });

// --- commands (window → core) ------------------------------------------------
// One camelCase function per snake_case Rust command. Argument keys are also
// snake_case, so every Rust handler must declare
// #[tauri::command(rename_all = "snake_case")] (tauri v2 defaults to camelCase).
// Long-running results come back as events. The immediate return only confirms
// whether the bounded host→sidecar transport accepted the command.
export type SidecarAcceptance = 'accepted' | 'coalesced' | 'rejected';

const invokeSidecar = async (command: string, args?: Record<string, unknown>): Promise<void> => {
  if (MOCK) return mockCmd(command, args);
  const acceptance = await invokeFinite<SidecarAcceptance>(command, args);
  if (acceptance === 'rejected') {
    throw new Error('Exec couldn’t complete that action. Try again.');
  }
};

/** Start a session; `mode` is the summon gesture the hotkey layer resolved. */
export const wake = (mode: Mode): Promise<void> => invokeSidecar('wake', { mode });

/** Mode 1 second tap: commit the captured utterance and let the agent run. */
export const send = (): Promise<void> => invokeSidecar('send');

/** Abort whatever is in flight (STT, LLM, TTS) and return to idle. */
export const cancel = (): Promise<void> => invokeSidecar('cancel');

/** Upgrade the current session to Mode 2 (locked, full-duplex). */
export const lockHandsfree = (): Promise<void> => invokeSidecar('lock_handsfree');

/** Finish the session and hide the overlay; transcript goes to the store. */
export const endSession = (): Promise<void> => invokeSidecar('end_session');

/** Detach the running task from the overlay; a toast reports when it finishes. */
export const backgroundCurrent = (): Promise<void> =>
  MOCK ? mockCmd('background_current') : invokeFinite('background_current');

/** Answer a HITL gate. `id` must echo the `agent:approval_needed` event's id. */
export const approve = (id: string, allow: boolean): Promise<void> =>
  invokeSidecar('approve', { id, allow });

/** Silence wake/summon for `mins` minutes (meetings, screen shares). */
export const snooze = (mins: number): Promise<void> =>
  MOCK ? mockCmd('snooze', { mins }) : invokeFinite('snooze', { mins });

/**
 * Open the Hub window on a route — one of the hub's own route keys ('live' |
 * 'skills' | 'voice' | 'perms' | 'settings' | 'profile' | 'session:<id>',
 * see ui/hub/main.tsx `navigate`). Core relays the route back to the hub
 * webview as a `hub:navigate` event.
 */
export const openHub = (page: string): Promise<void> =>
  MOCK ? mockCmd('open_hub', { page }) : invokeFinite('open_hub', { page });

/** Open the Hub on a session route. Voice pill visibility is independent. */
export const expandSession = (sessionId: string): Promise<void> =>
  MOCK
    ? mockCmd('expand_session', { session_id: sessionId })
    : invokeFinite('expand_session', { session_id: sessionId });

/** Reverse Flow F: hide the hub, bring back the resting pill (hub sidebar
 *  button; the hub's native ✕ takes the same path core-side). */
export const collapseToPill = (): Promise<void> =>
  MOCK ? mockCmd('collapse_to_pill') : invokeFinite('collapse_to_pill');

export const openCoreSession = (
  sessionId: string,
  cwd: string,
  title?: string,
): Promise<void> => invokeSidecar('open_core_session', { session_id: sessionId, cwd, title });

export const focusCoreSession = (sessionId: string): Promise<void> =>
  invokeSidecar('focus_core_session', { session_id: sessionId });

export const closeCoreSession = (sessionId: string): Promise<void> =>
  invokeSidecar('close_core_session', { session_id: sessionId });

/** Discard active capture and silence TTS without cancelling an agent turn. */
export const releaseCoreVoice = (): Promise<void> => invokeSidecar('release_core_voice');

/** Type into a chat-tab session from the Hub. */
export const sendText = (sessionId: string, text: string): Promise<void> =>
  invokeSidecar('send_text', { session_id: sessionId, text });

export type ModelProfile = 'fast' | 'balanced' | 'powerful';

/** Switch the brain model within the configured provider for future turns. */
export const setModelProfile = (profile: ModelProfile): Promise<void> =>
  invokeSidecar('set_model_profile', { profile });

/**
 * Ask core to resize the overlay window for a visual state. The view requests
 * (rather than resizing itself) so the native panel and the CSS transition
 * animate together instead of the window clipping mid-tween.
 */
export const resizeFor = (state: string): Promise<void> =>
  MOCK ? mockCmd('resize_for', { state }) : invokeFinite('resize_for', { state });

/** Persist that first-run onboarding actually finished. */
export const completeOnboarding = (): Promise<void> =>
  MOCK ? mockCmd('complete_onboarding') : invokeFinite('complete_onboarding');

/**
 * Open System Settings on the Privacy pane for one macOS grant so the user
 * lands on the exact switch. `perm` is 'mic' | 'accessibility' | 'screen'.
 * The OS never lets an app flip the switch itself — the perms:changed rows
 * confirm the grant live once the user does it.
 */
export const openPermission = (perm: 'mic' | 'accessibility' | 'screen'): Promise<void> =>
  // Interactive native permission prompt: user-paced, so intentionally unbounded.
  MOCK ? mockCmd('open_permission', { perm }) : invoke('open_permission', { perm });

/** Open an http(s) URL in the system browser. Used for OAuth provider pages so
 * login never happens inside the Tauri onboarding webview. */
export const openExternalUrl = (url: string): Promise<void> =>
  MOCK
    ? (window.open(url, '_blank', 'noopener,noreferrer'), mockCmd('open_external_url', { url }))
    : invokeFinite('open_external_url', { url });

// --- initial-state pull (core → window, once on mount) --------------------------

/** What `get_state` returns: the current board plus any sticky error. */
export interface InitialState {
  /** Latest FSM snapshot, or null if nothing has been broadcast yet. */
  state: StateChangedPayload | null;
  /** Sticky error to paint (boot failure / fatal), or null. */
  error: ErrorPayload | null;
}

/**
 * Pull the current state on mount. Tauri never replays events, and a fast
 * sidecar-boot FAILURE fires its `error` + `state:changed` within milliseconds
 * — before a window's listeners register. Every window calls this once so a
 * missed broadcast (notably the boot-error face) is still painted.
 */
export const getState = (): Promise<InitialState> =>
  MOCK ? Promise.resolve({ state: devLastState(), error: null }) : invokeFinite('get_state');

// --- window self-management -----------------------------------------------------

/**
 * Hide the window this code runs in. Used by onboarding's "Finish setup":
 * the core only hides the wizard on its native ✕ (main.rs CloseRequested),
 * so a flow that ends INSIDE the page must dismiss its own window or it
 * stays open behind the hub. Allowed by capabilities/default.json
 * (core:window:allow-hide).
 */
export const hideCurrentWindow = (): Promise<void> =>
  MOCK ? mockCmd('hideCurrentWindow') : getCurrentWindow().hide();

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

// --- memory hub commands (feature spec T14 / T15) -------------------------------

/** Ask voxm to search memory. Results arrive as a `memory:result` event. */
export const memorySearch = (query: string, kind?: string): Promise<void> =>
  invokeSidecar('memory_search', { query, kind });

export const memoryGet = (id: string): Promise<void> =>
  invokeSidecar('memory_get', { id });

export const memoryList = (
  filters?: Record<string, unknown>,
  limit?: number,
  cursor?: string,
): Promise<void> => invokeSidecar('memory_list', { filters, limit, cursor });

export const memoryCreate = (
  node: Record<string, unknown>,
  edges?: Record<string, unknown>[],
): Promise<void> => invokeSidecar('memory_create', { node, edges });

export const memoryUpdate = (id: string, patch: Record<string, unknown>): Promise<void> =>
  invokeSidecar('memory_update', { id, patch });

export const memoryDelete = (id: string): Promise<void> =>
  invokeSidecar('memory_delete', { id });

export const memoryPin = (id: string, pinned: boolean): Promise<void> =>
  invokeSidecar('memory_pin', { id, pinned });

/** Forget one memory node by id. A `memory:changed` event follows on success. */
export const memoryForget = (id: string): Promise<void> =>
  invokeSidecar('memory_forget', { id });

/** Request voxm resource stats. Results arrive as a `memory:stats` event. */
export const memoryGetStats = (): Promise<void> => invokeSidecar('memory_get_stats');
