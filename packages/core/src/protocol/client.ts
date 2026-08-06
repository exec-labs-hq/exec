/**
 * Client protocol — the seam between exec core and every client (PLAN §1, §3).
 *
 * This file is the wall: the Ink CLI today and the Tauri panels later consume
 * ONLY these types plus the `SessionClient` interface. Nothing here may leak a
 * core internal (Kernel, EventBus, scheduler…) — clients that respect this
 * seam survive the process split unchanged.
 * Data flow: VoxSession (core) → Snapshot → subscribe() → client render;
 * user intents flow back as SessionClient commands (runTurn / interrupt / …).
 */

// --- view-model types -------------------------------------------------------

/** Session lifecycle state driving the orb, theme, and key handling. */
export type ExecState =
  'idle' | 'locked' | 'listening' | 'thinking' | 'acting' | 'narrating' | 'awaiting' | 'error';

/** One tool invocation as the UI sees it — args for display, status for the
 * pending→ok/failed glyph, raw kept for detail views. */
export interface ToolLine {
  id: string;
  name: string;
  args: Record<string, unknown>;
  summary: string;
  raw: unknown;
  status: 'pending' | 'ok' | 'failed';
}

/** A line exec spoke aloud; divergence is the faithfulness score (0 = the
 * spoken claim is fully backed by confirmed events). */
export interface SpokenLine {
  text: string;
  divergence: number;
}

/** The in-flight turn: everything accumulated since the user's utterance,
 * cleared when the turn lands in `history`. */
export interface CurrentTurn {
  turnId: number;
  utterance: string;
  spoken: SpokenLine[];
  tools: ToolLine[];
  reasoning: string[];
}

/** A pending tool approval shown while the session is `awaiting` — the client
 * answers it via `respondPermission`. */
export interface PermissionView {
  action: string;
  command: string;
  /** Owning background task, when this gate came from worker execution. */
  taskId?: string;
  /** Kernel tool-call id this answer will resolve, when known. */
  toolCallId?: string;
  /** Risk class from the approval policy. */
  risk?: 'safe' | 'reversible' | 'irreversible';
}

/** One completed turn, compressed for the history strip. */
export interface HistoryItem {
  turnId: number;
  utterance: string;
  actions: number;
  outcome: string;
}

/** Fast simple/complex routing state from the Live Host. */
export interface DelegationView {
  mode: 'single_worker' | 'multi_worker_candidate';
  planningRecommended: boolean;
  confidence: number;
  reasons: string[];
}

/** Live-host state as clients see it. The host is the conversation router
 * between user speech and background worker tasks. */
export interface LiveHostView {
  state: 'idle' | 'routing' | 'working' | 'speaking';
  activeTaskId: string | null;
  lastIntent: string | null;
  lastSpoken: string | null;
  delegation: DelegationView | null;
}

/** Concrete model/provider assignment for a worker role. */
export interface WorkerModelView {
  provider: string;
  model: string;
  reasoningEffort?: 'low' | 'medium' | 'high';
}

export type TaskState = 'queued' | 'running' | 'waiting_for_permission' | 'blocked' | 'completed' | 'cancelled' | 'failed';
export type TaskPhase = 'queued' | 'planning' | 'reading' | 'editing' | 'testing' | 'permission' | 'blocked' | 'done';

/** One compact lifecycle event from a background worker task. Named aliases
 * keep JSON Schema generators from widening indexed-access types. */
export interface TaskEventView {
  taskId: string;
  state: TaskState;
  phase: TaskPhase;
  summary: string;
  ts: number;
  detail?: string;
  source?: 'host' | 'worker' | 'tool' | 'permission' | 'system';
  toolName?: string;
  toolCallId?: string;
  verification?: string;
  risk?: string;
}

/** One background worker task as clients see it. */
export interface TaskView {
  id: string;
  title: string;
  instruction: string;
  model: string;
  workerRole?: 'planner' | 'researcher' | 'coder' | 'reviewer' | 'verifier' | 'summarizer';
  modelAssignment?: WorkerModelView;
  toolPolicy?: 'read_only' | 'write' | 'verify' | 'no_tools';
  state: TaskState;
  phase: TaskPhase;
  summary: string;
  detail?: string;
  /** Why a queued task has not started, in plain language, for example another
   * task holding the workspace. Absent when the task is not waiting. Carried
   * separately from `summary` so a wait never hides what the task is for. */
  blockedReason?: string;
  createdAt: number;
  updatedAt: number;
  recentEvents: TaskEventView[];
}

/** Durable user-visible session branch/worktree state when git isolation exists. */
export interface SessionWorkspaceView {
  sessionId: string;
  repoRoot: string;
  baseBranch: string;
  sessionBranch: string;
  sessionWorktreePath?: string;
}

/** Merge/recovery state shown at a high level, never as conflict markers. */
export interface MergeView {
  state: 'idle' | 'merging' | 'recovering' | 'blocked' | 'done';
  activeWorkerId: string | null;
  summary: string | null;
  userActionRequired: boolean;
}

/** Memory activity summary for UI/protocol surfaces. */
export interface MemoryActivityView {
  lastWrite: string | null;
  lastRead: string | null;
  usedNotes: number;
}

/** A finalized line in the scrollable transcript (rendered once via <Static>). */
export type TranscriptKind = 'you' | 'exec' | 'tool' | 'result' | 'error' | 'system';

/** One immutable transcript row; `id` is stable so clients can key lists. */
export interface TranscriptItem {
  id: string;
  kind: TranscriptKind;
  label: string;
  text: string;
}

/** The single source of UI truth. VoxSession owns one and re-publishes a fresh
 * object on every change; clients render it verbatim and keep no state of
 * their own beyond scroll position. */
export interface Snapshot {
  /** Conversation identity; distinct tabs may share the same cwd. */
  sessionId: string;
  state: ExecState;
  /** Engine-boundary microphone privacy gate. This is the shared display truth
   * for every window, not a per-surface preference. */
  muted: boolean;
  brain: string;
  /** resolved brain model id (e.g. shown in the composer) — clients must read
   * it here, never from kernel internals. */
  model: string;
  cwd: string;
  partial: string;
  currentTurn: CurrentTurn | null;
  history: HistoryItem[];
  /** full scrollable conversation: user, exec, tool calls + results, errors. */
  transcript: TranscriptItem[];
  /** Real-time host routing state for live/background work. */
  liveHost: LiveHostView;
  /** Background worker tasks tracked independently from the voice epoch. */
  tasks: TaskView[];
  /** Optional git/session isolation state. */
  sessionWorkspace: SessionWorkspaceView | null;
  /** Optional merge/recovery state. */
  merge: MergeView;
  /** Optional memory read/write summary. */
  memoryActivity: MemoryActivityView;
  permission: PermissionView | null;
  error: string | null;
}

// --- session commands ---------------------------------------------------------

/**
 * The command surface a client drives a session through. `VoxSession`
 * implements it in-process today; a future Tauri shell talks to the same
 * interface over IPC. Clients must depend on this interface — never on
 * `VoxSession` itself — so the transport can change without touching them.
 */
export interface SessionClient {
  /** Current UI truth; also the first value `subscribe` delivers. */
  snapshot(): Snapshot;
  /** Subscribe to snapshot changes; returns the unsubscribe function. */
  subscribe(cb: (s: Snapshot) => void): () => void;
  /** Run one user turn to completion (ignored if a turn is already running). */
  runTurn(text: string): Promise<void>;
  /** Barge-in: abort the running turn, cancel speech, deny open permissions.
   * `said` is what the user said over exec, kept for the trace. */
  interrupt(said?: string): Promise<void>;
  /** Resolve the pending `awaiting` permission (no-op when none is open). */
  respondPermission(approved: boolean, taskId?: string): boolean | void;
  /** True while a turn is running — clients gate input on it. */
  readonly busy: boolean;
}

// --- helpers -----------------------------------------------------------------

/** Coerce an unknown payload into a plain record for display; anything that
 * isn't a non-array object becomes `{}` so render code never branches. */
export function normalizeRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}
