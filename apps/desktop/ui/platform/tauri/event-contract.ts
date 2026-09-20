/**
 * TS mirror of the Rust IPC event contract (src-tauri/src/ipc.rs, report §9).
 * Why: this is the protocol seam — if a name or payload drifts from the Rust
 * side, windows silently render nothing. Change both sides in one commit.
 * How it fits: native hosts emit these events → ipc.ts wraps them in typed listeners
 * → the components/hooks (useCoreEvent/useAppState - the only
 * sanctioned subscribers) → each window's React components render. No logic
 * lives here, only shapes.
 */

// --- state vocabulary (serde snake_case mirrors of state.rs enums) ----------

/** Every FSM situation the core can broadcast; overlay maps these to S0–S9. */
export type SessionState =
  | 'idle'
  | 'listening'
  | 'ptt_capture'
  | 'handsfree_locked'
  | 'thinking'
  | 'speaking'
  | 'acting'
  | 'background'
  | 'error';

/** Which summon gesture started the session: push-to-talk vs hands-free. */
export type Mode = 'push_to_talk' | 'hands_free';

// --- event names (literal strings — must match the Rust `emit` calls) -------
// Separator is ':' not '.': tauri v2 validates event names and aborts with
// `IllegalEventName` on anything outside [a-zA-Z0-9-/:_] — dots are forbidden.

/** Every native event, as `as const` literals so keys stay checkable. */
export const EVENTS = {
  /** FSM transition; the only event windows are *required* to handle. */
  stateChanged: 'state:changed',
  /** Engine-boundary microphone privacy state, mirrored from the canonical snapshot. */
  voiceMuted: 'voice:muted',
  /** Mic energy for the waveform, batched to 30 Hz so the webview never chokes. */
  audioLevel: 'audio:level',
  /** Something broke; the pill becomes the error dialog (S8). */
  error: 'error',
  /** macOS permission snapshot changed; the console re-renders its status. */
  permsChanged: 'perms:changed',
  /** Exec Console finished mounting a session — only now may the pill collapse.
   * Emitted exactly once per page lifetime; the Rust side latches it. */
  consoleReady: 'console:ready',
  /** Core-driven deep link: route the Exec Console content pane (open_exec_console's `page`). */
  consoleNavigate: 'console:navigate',
  /** Shell-driven UI hint (IDE redesign): the Exec Console gained/lost focus, so the
   * voice capsule should dock into the IDE / undock back to the floating pill.
   * Emitted by the Tauri shell (main.rs), not a child process. */
  dockChanged: 'dock:changed',
  /** RESERVED — chat tabs drive live session lifecycle directly; durable
   * conversation-list hydration uses the SQLite store. Do not subscribe. */
  sessionListUpdated: 'session:list_updated',
  /** Memory console search results returned from execm (feature spec T14). */
  memoryResult: 'memory:result',
  /** Full memory node lookup/create/update/pin result. */
  memoryItem: 'memory:item',
  /** Full memory node list for Exec Console management. */
  memoryList: 'memory:list',
  /** execm resource stats (feature spec T15 telemetry). */
  memoryStats: 'memory:stats',
  /** Memory store changed after a write/forget/import (feature spec T14). */
  memoryChanged: 'memory:changed',
  /** Persistent capability health transition from the native host. */
  serviceHealth: 'service:health',
  /** Managed desktop operation made meaningful progress. */
  operationProgress: 'operation:progress',
  /** Managed desktop operation reached its exactly-once terminal state. */
  operationTerminal: 'operation:terminal',
  /** Native service needs a fresh short-lived Clerk bearer token. */
  authRefreshRequired: 'auth:refresh-required',
  /** System-browser OAuth returned to the validated native callback. */
  authOAuthCallback: 'auth:oauth-callback',
  /** The native Clerk session signed in or out; other windows must re-sync. */
  authSessionChanged: 'auth:session-changed',
  /** The signed Workspace claim changed; the Console must re-resolve its gate. */
  authWorkspaceChanged: 'auth:workspace-changed',
  /** The shell intercepted the Exec Console ✕ and wants the renderer to confirm
   * the quit instead of silently backgrounding. Emitted by main.rs, console only. */
  windowCloseRequested: 'window:close-requested',
  /** The shell dismissed the close confirmation or forced a background hide. */
  windowCloseCancelled: 'window:close-cancelled',
} as const;

// --- payload shapes ----------------------------------------------------------

/** Snapshot broadcast on every FSM transition (mirrors Rust `AppState`). */
export interface StateChangedPayload {
  state: SessionState;
  /** null while idle. */
  mode: Mode | null;
  session_id: string | null;
}

export interface VoiceMutedPayload { muted: boolean; }
export interface VoiceTranscriptPayload { messageId: string; text: string; createdAt: number; }

/** 30 Hz mic energy: one overall level + up to 16 bands for the waveform bars. */
export interface AudioLevelPayload {
  rms: number;
  /** ≤16 peak bands (Rust ships `Vec<f32>`): a tick that drained fewer than
   * 16 samples ships fewer bands, so consumers must pad — the shared
   * waveform pads missing bands with `rms`. Never index a fixed peaks[15]. */
  peaks: number[];
}

/** Error surfaced to the user. `transient` errors auto-dismiss; others block. */
export interface ErrorPayload {
  kind: string;
  message: string;
  /** Optional deep link (e.g. macOS Settings pane) that fixes the problem. */
  fix_deeplink?: string;
  transient: boolean;
}

/** A macOS grant fact. `unknown` is a probe failure, never a denial. */
export type PermissionState = 'granted' | 'not_granted' | 'unknown';

/** The host platform the independent permission service identified. */
export type PermissionPlatform = 'macos' | 'unsupported' | 'unknown';

/** Mirrors the standalone native Permission Service snapshot. */
export interface PermissionSnapshot {
  platform: PermissionPlatform;
  accessibility: PermissionState;
  screenRecording: PermissionState;
  microphone: PermissionState;
}

/** Route the console should show: 'live', a static page key, or 'session:<id>'. */
export interface ConsoleNavigatePayload {
  page: string;
}

/** Exec Console focus state → whether the voice capsule should be docked in the IDE.
 * docked=true when the Exec Console is focused (capsule slides into the IDE and the
 * floating overlay pill hides); docked=false when focus leaves (overlay pill
 * returns as the global voice entry point). UI-only hint from the shell. */
export interface DockChangedPayload {
  docked: boolean;
}

/** One compact memory hit from the Exec Console search (mirrors
 * `packages/core/src/memory/types.ts#MemorySearchHit`). */
export interface MemoryHit {
  id: string;
  kind: 'trace' | 'fact' | 'episode' | 'standing_context';
  text: string;
  summary?: string;
  score?: number;
  source: {
    kind: 'agent' | 'screen' | 'meeting' | 'tool' | 'user' | 'code' | 'document' | 'import';
    id?: string;
  };
  scope: {
    kind: 'user' | 'workspace' | 'session';
    userId: string;
    workspaceId?: string;
    sessionId?: string;
  };
  entities: string[];
  tags: string[];
  refs: string[];
  provenance: Record<string, string>;
}

export type MemoryApiStatus = 'ready' | 'disabled' | 'error';

export interface MemoryResultPayload {
  hits: MemoryHit[];
  status?: MemoryApiStatus;
}

export interface MemoryItemPayload {
  node: MemoryHit | null;
  status?: MemoryApiStatus;
}

export interface MemoryListPayload {
  nodes: MemoryHit[];
  nextCursor?: string;
  status?: MemoryApiStatus;
}

export interface MemoryStatsPayload {
  stats: {
    nodeCount: number;
    edgeCount: number;
    walBytes: number;
    snapshotBytes: number;
    codeIndexWorkspaces: number;
    queryCacheEntries: number;
    queryCacheHits: number;
    queryCacheMisses: number;
  };
  status?: MemoryApiStatus;
}

export interface MemoryChangedPayload {
  nodeCount: number;
  status?: MemoryApiStatus;
}

export type ServiceName = 'core' | 'audio' | 'memory' | 'auth' | 'editor';
export type ServiceHealthState = 'healthy' | 'degraded' | 'recovering' | 'unavailable' | 'incompatible';
export interface ServiceHealthPayload {
  service: ServiceName;
  state: ServiceHealthState;
  message: string;
  retryable: boolean;
}

/** Events that carry no data — the name itself is the message. */
export type EmptyPayload = Record<string, never>;

// --- typed listener map --------------------------------------------------------

/** Event name → payload. `ipc.on()` uses this so a typo'd name or wrong handler
 * shape is a compile error instead of a silently-dead listener. */
export interface PublicUser {
  id: string;
  email: string;
  email_verified: boolean;
  display_name: string;
  given_name: string;
  family_name: string;
  avatar_url: string;
}
export interface EventPayloadMap {
  'state:changed': StateChangedPayload;
  'voice:muted': VoiceMutedPayload;
  'voice:transcript': VoiceTranscriptPayload;
  'audio:level': AudioLevelPayload;
  error: ErrorPayload;
  'perms:changed': PermissionSnapshot;
  'console:ready': EmptyPayload;
  'console:navigate': ConsoleNavigatePayload;
  'dock:changed': DockChangedPayload;
  'session:list_updated': EmptyPayload;
  'memory:result': MemoryResultPayload;
  'memory:item': MemoryItemPayload;
  'memory:list': MemoryListPayload;
  'memory:stats': MemoryStatsPayload;
  'memory:changed': MemoryChangedPayload;
  'service:health': ServiceHealthPayload;
  'operation:progress': import('./operations.js').OperationSnapshot;
  'operation:terminal': import('./operations.js').OperationSnapshot;
  'auth:refresh-required': EmptyPayload;
  'auth:oauth-callback': string;
  'auth:session-changed': EmptyPayload;
  'auth:workspace-changed': EmptyPayload;
  'window:close-requested': EmptyPayload;
  'window:close-cancelled': EmptyPayload;
  // Goal events are hints to refetch, never carriers of content: they hold no
  // objective text, no path, and no command output.
  'exec://goal-schedules-changed': EmptyPayload;
  'exec://goal-run-changed': GoalRunChangedPayload;
  // Notification events are invalidations. Consumers refetch their snapshots;
  // notification content never travels in a broadcast payload.
  'exec://notifications-changed': EmptyPayload;
  // Review events are identifier-only invalidations. Review content is read
  // from the coordinator's authenticated immutable projection.
  'review:changed': import('../../features/reviews/model/contracts.js').ReviewChanged;
  // Delegation events are hints to refetch, never carriers of content. They
  // hold only the affected thread; the renderer re-reads its narrow snapshot.
  'exec://orchestration-changed': OrchestrationChangedPayload;
}

export interface OrchestrationChangedPayload {
  threadId: string;
}

export interface GoalRunChangedPayload {
  runId: string;
}
