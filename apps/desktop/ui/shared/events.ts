/**
 * TS mirror of the Rust IPC event contract (src-tauri/src/ipc.rs, report §9).
 * Why: this is the protocol seam — if a name or payload drifts from the Rust
 * side, windows silently render nothing. Change both sides in one commit.
 * How it fits: core emits these events → ipc.ts wraps them in typed listeners
 * → the ui/shared/react hooks (useCoreEvent/useAppState/usePerms — the only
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

/** Tool step lifecycle shown in the overlay's amber tool rows. */
export type ToolStatus = 'running' | 'ok' | 'error';

/** Blast radius of an approval-gated action; drives the HITL card styling. */
export type Risk = 'low' | 'medium' | 'high';

// --- event names (literal strings — must match the Rust `emit` calls) -------
// Separator is ':' not '.': tauri v2 validates event names and aborts with
// `IllegalEventName` on anything outside [a-zA-Z0-9-/:_] — dots are forbidden.

/** Every event the core emits, as `as const` literals so keys stay checkable. */
export const EVENTS = {
  /** Native account state changed; contains profile/status only, never credentials. */
  authChanged: 'auth:changed',
  /** FSM transition; the only event windows are *required* to handle. */
  stateChanged: 'state:changed',
  /** Mic energy for the waveform, batched to 30 Hz so the webview never chokes. */
  audioLevel: 'audio:level',
  /** Streaming STT hypothesis — may be rewritten by later partials. */
  sttPartial: 'stt:partial',
  /** Committed utterance text, once per turn. */
  sttFinal: 'stt:final',
  /** One LLM token; append to the caption stream. */
  agentToken: 'agent:token',
  /** Tool step started/finished; keyed by `id` so rows update in place. */
  agentTool: 'agent:tool',
  /** Human-in-the-loop gate — core is blocked until `approve(id, allow)`. */
  agentApprovalNeeded: 'agent:approval_needed',
  /** TTS audio started; overlay switches to speaking visuals. */
  ttsPlaying: 'tts:playing',
  /** Barge-in flush finished; safe to show the listening state again. */
  ttsFlushed: 'tts:flushed',
  /** Something broke; the pill becomes the error dialog (S8). */
  error: 'error',
  /** macOS permission snapshot changed; onboarding + console re-render ladders. */
  permsChanged: 'perms:changed',
  /** Voice modifier keys' held-state; emitted only while onboarding is visible
   * so the wizard lights each keycap as it's physically pressed (one by one). */
  voiceKeys: 'voicekeys:changed',
  /** Wipe accumulated conversation views (empty payload). Fired when onboarding
   * finishes so the console's event-mirror transcript drops the practice exchange. */
  sessionReset: 'session:reset',
  /** Exec Console finished mounting a session — only now may the pill collapse.
   * Emitted exactly once per page lifetime; the Rust side latches it. */
  consoleReady: 'console:ready',
  /** Core-driven deep link: route the Exec Console content pane (open_exec_console's `page`). */
  consoleNavigate: 'console:navigate',
  /** Shell-driven UI hint (IDE redesign): the Exec Console gained/lost focus, so the
   * voice capsule should dock into the IDE / undock back to the floating pill.
   * Emitted by the Tauri shell (main.rs), NOT the core sidecar. */
  dockChanged: 'dock:changed',
  /** RESERVED — chat tabs drive live session lifecycle directly; durable
   * conversation-list hydration uses the SQLite store. Do not subscribe. */
  sessionListUpdated: 'session:list_updated',
  /** Background task progress; toast window renders these. */
  taskUpdated: 'task:updated',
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
} as const;

// --- payload shapes ----------------------------------------------------------

/** Snapshot broadcast on every FSM transition (mirrors Rust `AppState`). */
export interface StateChangedPayload {
  state: SessionState;
  /** null while idle. */
  mode: Mode | null;
  session_id: string | null;
}

/** 30 Hz mic energy: one overall level + up to 16 bands for the waveform bars. */
export interface AudioLevelPayload {
  rms: number;
  /** ≤16 peak bands (Rust ships `Vec<f32>`): a tick that drained fewer than
   * 16 samples ships fewer bands, so consumers must pad — the shared
   * waveform pads missing bands with `rms`. Never index a fixed peaks[15]. */
  peaks: number[];
}

/** Streaming or final transcript text. */
export interface TranscriptPayload {
  text: string;
}

/** One LLM output token. */
export interface AgentTokenPayload {
  /** Owning conversation — never empty. Consumers MUST drop tokens whose id
   * isn't the session they render: a backgrounded turn (Flow D) keeps
   * streaming after a new foreground session takes the board, and an
   * unfiltered append would interleave two conversations in one caption. */
  session_id: string;
  text: string;
}

/** A tool step; the same `id` is re-emitted as status moves running→ok/error. */
export interface AgentToolPayload {
  /** Owning conversation — never empty; same filtering contract as
   * `AgentTokenPayload.session_id` (Flow D: drop rows from other sessions). */
  session_id: string;
  id: string;
  name: string;
  /** Human sentence for the row, e.g. "Reading ~/notes/todo.md". */
  summary: string;
  /** Truncated terminal result body, present on settled tool events. */
  result?: string;
  status: ToolStatus;
  elapsed_ms: number;
}

/** An action awaiting explicit user consent; answer with `approve(id, allow)`. */
export interface ApprovalNeededPayload {
  id: string;
  description: string;
  risk: Risk;
}

/** Error surfaced to the user. `transient` errors auto-dismiss; others block. */
export interface ErrorPayload {
  kind: string;
  message: string;
  /** Optional deep link (e.g. macOS Settings pane) that fixes the problem. */
  fix_deeplink?: string;
  transient: boolean;
}

/** Current macOS permission grants. true/false = observed granted/denied;
 * null = the core cannot observe that grant yet (only Accessibility is
 * watchable today) — renderers show null as pending ("…"), never as denied. */
export interface PermsChangedPayload {
  mic: boolean | null;
  accessibility: boolean;
  screen: boolean | null;
}

/** Live held-state of the two voice modifier keys (mirrors Rust `VoiceKeys`).
 * Onboarding-only: lights each keycap as it's physically pressed, one by one. */
export interface VoiceKeysPayload {
  right_option: boolean;
  right_command: boolean;
}

/** Route the console should show: 'live', a static PAGES key ('skills' | 'voice'
 * | 'perms' | 'settings' | 'profile'), or 'session:<id>'. */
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

/** Progress of a backgrounded task, rendered as a toast. */
export interface TaskUpdatedPayload {
  session_id: string;
  task_id?: string | null;
  status: string;
  phase?: string | null;
  summary: string;
  detail?: string | null;
  worker_role?: string | null;
  model_provider?: string | null;
  model?: string | null;
  tool_policy?: string | null;
  merge_state?: string | null;
  memory_used_notes?: number | null;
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
export type ServiceHealthState = 'healthy' | 'degraded' | 'recovering' | 'unavailable';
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
  locale: string;
}
export interface AuthView {
  phase: 'loading' | 'signed_out' | 'signing_in' | 'signed_in' | 'error';
  reason: string;
  user: PublicUser | null;
  message: string | null;
}

export interface EventPayloadMap {
  'auth:changed': AuthView;
  'state:changed': StateChangedPayload;
  'audio:level': AudioLevelPayload;
  'stt:partial': TranscriptPayload;
  'stt:final': TranscriptPayload;
  'agent:token': AgentTokenPayload;
  'agent:tool': AgentToolPayload;
  'agent:approval_needed': ApprovalNeededPayload;
  'tts:playing': EmptyPayload;
  'tts:flushed': EmptyPayload;
  error: ErrorPayload;
  'perms:changed': PermsChangedPayload;
  'voicekeys:changed': VoiceKeysPayload;
  'session:reset': EmptyPayload;
  'console:ready': EmptyPayload;
  'console:navigate': ConsoleNavigatePayload;
  'dock:changed': DockChangedPayload;
  'session:list_updated': EmptyPayload;
  'task:updated': TaskUpdatedPayload;
  'memory:result': MemoryResultPayload;
  'memory:item': MemoryItemPayload;
  'memory:list': MemoryListPayload;
  'memory:stats': MemoryStatsPayload;
  'memory:changed': MemoryChangedPayload;
  'service:health': ServiceHealthPayload;
  'operation:progress': import('./operations.js').OperationSnapshot;
  'operation:terminal': import('./operations.js').OperationSnapshot;
}
