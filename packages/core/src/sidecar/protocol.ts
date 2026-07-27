/**
 * Sidecar protocol v1 — NDJSON seam between the Tauri host and the exec sidecar.
 *
 * Mirror of `apps/desktop/src-tauri/src/sidecar/protocol.rs`; the two files must
 * stay in lockstep and this one is the single source of truth on the TS side.
 * The sidecar is a headless Node process wrapping VoxSession: the host writes
 * one JSON object per line to its stdin (`HostToSidecar`), the sidecar writes
 * one JSON object per line to its stdout (`SidecarToHost`). stdout carries
 * protocol ONLY — sidecar diagnostics go to stderr. Data flow:
 * `host stdin line → parseHostToSidecar → gesture/command on VoxSession` and
 * `VoxSession snapshot/kernel events → encodeSidecarToHost → host stdout`.
 *
 * Handshake: the host's first line is `hello{v}`; the sidecar answers
 * `ready{...}` once the stack is up (or `fatal` + exit on version mismatch
 * or unrecoverable boot failure). Every message uses discriminant key `t`.
 */

import type { Snapshot, SpokenLine, ToolLine } from '../protocol/client.js';
import type { CanonicalEvent } from '../core/events.js';
export { PROTOCOL_VERSION } from './protocol.generated.js';

// --- host → sidecar messages ---------------------------------------------------

/**
 * `hello` — the host's FIRST line after spawning the sidecar. Carries the
 * protocol version the host speaks. The sidecar must compare `v` against
 * {@link PROTOCOL_VERSION}: on match it proceeds to boot and eventually sends
 * `ready`; on mismatch it sends `fatal{message}` and exits.
 */
export interface HelloMsg {
  t: 'hello';
  /** Host's protocol version (compare with PROTOCOL_VERSION). */
  v: number;
}

/**
 * `talk_key` — legacy toggle command used by tray/UI buttons. Physical
 * hotkeys use `ptt_start` / `ptt_stop`.
 */
export interface TalkKeyMsg {
  t: 'talk_key';
  session_id?: string;
}

/**
 * `ptt_start` — physical push-to-talk key went down. The sidecar must open
 * capture immediately; if exec is speaking/working this acts as barge-in and
 * starts capture for the user's interruption.
 */
export interface PttStartMsg {
  t: 'ptt_start';
  session_id?: string;
}

/**
 * `ptt_stop` — physical push-to-talk key came up. The sidecar must finalize
 * the current capture and run the utterance if any speech was transcribed.
 */
export interface PttStopMsg {
  t: 'ptt_stop';
  session_id?: string;
}

/**
 * `lock_start` — the user pressed the hands-free chord. The sidecar
 * must call `DialogueController.startLock()`: mic stays open, turns run on
 * VAD/turn-detection until `lock_stop`.
 */
export interface LockStartMsg {
  t: 'lock_start';
  session_id?: string;
}

/**
 * `lock_stop` — leave hands-free lock. The sidecar must call
 * `DialogueController.stopLock()` and return to idle push-to-talk behavior.
 */
export interface LockStopMsg {
  t: 'lock_stop';
  session_id?: string;
}

/**
 * `set_practice` — toggle practice mode. While `on`, the sidecar still captures
 * audio and runs the full FSM (so the onboarding tutorials' waveform + state
 * edges work), but the dialogue NEVER dispatches the agent turn — no LLM, no
 * TTS, no tools. The host sets it true for gestures performed inside the
 * onboarding wizard and false for every normal gesture, so onboarding can teach
 * the gesture without the agent speaking or acting in the background.
 */
export interface SetPracticeMsg {
  t: 'set_practice';
  session_id?: string;
  /** true = suppress agent turns; false = normal (agent runs). */
  on: boolean;
}

/**
 * `reset_session` — wipe the session to a clean slate (LLM context, transcript,
 * history, in-flight turn). The host sends it when the onboarding wizard
 * finishes so the practice exchange (real text-only turns run on this same
 * session) never bleeds into the user's real Live session.
 */
export interface ResetSessionMsg {
  t: 'reset_session';
  session_id?: string;
}

/**
 * `barge_in` — the user spoke/acted over exec's speech. The sidecar must call
 * `DialogueController.bargeIn()`: flush TTS playback immediately and reopen
 * listening. Distinct from `interrupt`, which also aborts the running turn.
 */
export interface BargeInMsg {
  t: 'barge_in';
  session_id?: string;
}

/**
 * `send_text` — the user typed a message in the host UI instead of speaking.
 * The sidecar must route it through `SessionClient.handleLiveUtterance(text)`.
 * Until true worker execution lands, task-like utterances use the legacy
 * foreground turn path as a temporary worker fallback.
 */
export interface SendTextMsg {
  t: 'send_text';
  session_id?: string;
  /** The user's typed utterance, verbatim. */
  text: string;
}

/** `set_model_profile` — switch the brain model without changing providers. */
export interface SetModelProfileMsg {
  t: 'set_model_profile';
  session_id?: string;
  /** Provider-safe model tier selected by the user. */
  profile: 'fast' | 'balanced' | 'powerful';
}

/**
 * `memory_search` — Hub-only search against local memory. Separate from
 * `send_text` so page loads and maintenance actions cannot start agent turns.
 */
export interface MemorySearchMsg {
  t: 'memory_search';
  /** Free-text query typed in the Memory Hub search box. */
  query: string;
  /** Optional MemoryKind filter ('fact', 'episode', etc.). */
  kind?: string;
}

/** `memory_get` — Hub-only full-node lookup by id. */
export interface MemoryGetMsg {
  t: 'memory_get';
  id: string;
}

/** `memory_list` — Hub-only full-node list for management views. */
export interface MemoryListMsg {
  t: 'memory_list';
  filters?: Record<string, unknown>;
  limit?: number;
  cursor?: string;
}

/** `memory_create` — Hub-only create of a local memory node. */
export interface MemoryCreateMsg {
  t: 'memory_create';
  node: Record<string, unknown>;
  edges?: Record<string, unknown>[];
}

/** `memory_update` — Hub-only patch of a local memory node. */
export interface MemoryUpdateMsg {
  t: 'memory_update';
  id: string;
  patch: Record<string, unknown>;
}

/** `memory_delete` — Hub-only delete-by-id against local memory. */
export interface MemoryDeleteMsg {
  t: 'memory_delete';
  id: string;
}

/** `memory_pin` — Hub-only user-visible pinned marker toggle. */
export interface MemoryPinMsg {
  t: 'memory_pin';
  id: string;
  pinned: boolean;
}

/** `memory_forget` — Hub-only forget-by-id against local memory. */
export interface MemoryForgetMsg {
  t: 'memory_forget';
  /** Memory node id to remove. */
  id: string;
}

/** `memory_get_stats` — Hub-only resource counter request for the Memory page. */
export interface MemoryGetStatsMsg {
  t: 'memory_get_stats';
}

/**
 * `interrupt` — hard stop. The sidecar must call `SessionClient.interrupt()`:
 * abort the running turn, cancel speech, deny any open permission prompt.
 */
export interface InterruptMsg {
  t: 'interrupt';
  session_id?: string;
}

/**
 * `permission` — the user answered the pending approval prompt (the one the
 * host learned about via a `permission_request` event / `Snapshot.permission`).
 * The sidecar must call `SessionClient.respondPermission(approved)`; it is a
 * no-op when no permission is open.
 */
export interface PermissionMsg {
  t: 'permission';
  session_id?: string;
  /** true = allow the tool to run, false = deny it. */
  approved: boolean;
}

/**
 * `shutdown` — the host is closing (quit, or replacing the sidecar). The
 * sidecar must stop voice + session cleanly and exit 0. The host should
 * still SIGKILL after a grace period in case the sidecar is wedged.
 */
export interface ShutdownMsg {
  t: 'shutdown';
}

export interface AuthSessionMsg { t: 'auth_session'; access_token: string; expires_at: number; generation: number; }
export interface AuthClearedMsg { t: 'auth_cleared'; }

/** Open one conversation kernel at its thread worktree. Idempotent by id. */
export interface OpenSessionMsg {
  t: 'open_session';
  session_id: string;
  cwd: string;
  title?: string;
}
export interface CloseSessionMsg { t: 'close_session'; session_id: string; }
export interface FocusSessionMsg { t: 'focus_session'; session_id: string; }
/** Release mic/TTS without interrupting any session's kernel turn. */
export interface ReleaseVoiceMsg { t: 'release_voice'; }

/** Every NDJSON message the host may write to the sidecar's stdin.
 * @discriminator t */
export type HostToSidecar =
  | HelloMsg
  | AuthSessionMsg
  | AuthClearedMsg
  | OpenSessionMsg
  | CloseSessionMsg
  | FocusSessionMsg
  | ReleaseVoiceMsg
  | TalkKeyMsg
  | PttStartMsg
  | PttStopMsg
  | LockStartMsg
  | LockStopMsg
  | SetPracticeMsg
  | ResetSessionMsg
  | BargeInMsg
  | SendTextMsg
  | SetModelProfileMsg
  | MemorySearchMsg
  | MemoryGetMsg
  | MemoryListMsg
  | MemoryCreateMsg
  | MemoryUpdateMsg
  | MemoryDeleteMsg
  | MemoryPinMsg
  | MemoryForgetMsg
  | MemoryGetStatsMsg
  | InterruptMsg
  | PermissionMsg
  | ShutdownMsg;

// --- sidecar → host messages ----------------------------------------------------

/**
 * `ready` — process-level handshake after the shared runtime has booted. It
 * does not open a conversation; the host follows with `open_session`.
 */
export interface ReadyMsg {
  t: 'ready';
  /** Sidecar's protocol version (must equal the host's `hello.v`). */
  v: number;
  /** Deprecated registry-of-one id, present only during bridge migration. */
  session_id?: string;
  /** false when STT/TTS degraded to no-ops (missing keys); typing still works. */
  voice_ok: boolean;
  /** false when the Rust execd audio engine failed to spawn; no mic/no playback. */
  engine_ok: boolean;
  /** Resolved brain name (e.g. "claude"). */
  brain: string;
  /** Resolved model id the brain runs. */
  model: string;
}

/**
 * `snapshot` — the full UI view-model, re-sent on EVERY change (VoxSession
 * publishes fresh objects; the sidecar forwards them verbatim). The host must
 * replace its rendered state wholesale — snapshots are self-contained truth,
 * never deltas, so a dropped line only costs staleness until the next one.
 */
export interface SnapshotMsg {
  t: 'snapshot';
  session_id: string;
  /** The full `Snapshot` from `src/protocol/client.ts`, unmodified. */
  snapshot: Snapshot;
}

/**
 * `event` — one canonical kernel event, forwarded live as the turn runs. The
 * host uses these for token-by-token streaming and tool activity that the
 * coarser `snapshot` flow would batch: at minimum it must handle
 * `assistant_text_delta`, `tool_call`, `tool_result`, `permission_request`,
 * and `error`. `turn_start` and `turn_end` are advisory, NOT part of the
 * minimum: turn boundaries are fully recoverable from the snapshot flow
 * (`currentTurn` appearing/clearing, `history` growing), and the Tauri host
 * deliberately consumes `turn_end` only for its `interrupted` flag — so no
 * core behavior may depend on hosts reacting to turn boundary events.
 * Events are ordered by `seq` within a session; the host filters by
 * `sessionId`.
 */
export interface EventMsg {
  t: 'event';
  session_id: string;
  /** The full `CanonicalEvent` from `src/core/events.ts`, unmodified. */
  event: CanonicalEvent;
}

/**
 * `level` — mic loudness for the host's waveform, ~30 Hz while the mic is
 * shipping frames. The host should render-and-forget (no buffering, no acks);
 * silence means no frames are flowing. NOTE: `v` here is the RMS level, not a
 * version — the one field-name collision in the protocol, kept for brevity on
 * the hottest message.
 */
export interface LevelMsg {
  t: 'level';
  /** RMS mic level, clamped to 0..1. */
  v: number;
}

/** A text turn is waiting for a process-wide execution slot. */
export interface QueueStateMsg {
  t: 'queue_state';
  session_id: string;
  queued: boolean;
}

/**
 * `fatal` — the sidecar cannot continue (version mismatch, boot failure it
 * couldn't degrade past, kernel death). Sent as the LAST line before exit.
 * The host must show the message and either restart the sidecar or fall back
 * to its native pipeline.
 */
export interface FatalMsg {
  t: 'fatal';
  /** Human-readable reason, quoted exactly in host logs/UI. */
  message: string;
}

export interface AuthTokenRequiredMsg { t: 'auth_token_required'; min_validity_seconds: number; observed_generation: number; }

/** Every NDJSON message the sidecar may write to its stdout.
 * @discriminator t */
export type SidecarToHost = ReadyMsg | SnapshotMsg | EventMsg | LevelMsg | QueueStateMsg | FatalMsg | AuthTokenRequiredMsg;

/** Code-generation root. Runtime frames are one member of either union; this
 * wrapper exists only so the schema generator can discover both directions. */
export interface ProtocolSchema {
  host_to_sidecar: HostToSidecar;
  sidecar_to_host: SidecarToHost;
}

// --- encoding -------------------------------------------------------------------

/** Encode a sidecar→host message as one NDJSON line (trailing `\n` included).
 * The only place sidecar stdout bytes are produced — nothing else may write
 * to stdout in the sidecar process. */
export function encodeSidecarToHost(msg: SidecarToHost): string {
  return JSON.stringify(msg) + '\n';
}

/** Encode a host→sidecar message as one NDJSON line. The real host does this
 * in Rust; this exists so tests can drive a sidecar with identical bytes. */
export function encodeHostToSidecar(msg: HostToSidecar): string {
  return JSON.stringify(msg) + '\n';
}

// --- decoding -------------------------------------------------------------------

/**
 * Incremental line splitter for the NDJSON stream. Feed it stdin chunks as
 * they arrive (they split anywhere, even mid-line, mid-UTF-8 is the caller's
 * concern — pass strings from a utf8-decoded stream or Buffers whole); it
 * returns every completed line with the `\n` stripped. Blank lines are
 * dropped so keep-alive newlines are harmless.
 */
export class NdjsonSplitter {
  private buf = '';

  /** Absorb one chunk, return all lines it completed (possibly none). */
  push(chunk: string | Buffer): string[] {
    this.buf += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    const lines = this.buf.split('\n');
    // Last element is the partial tail (or '' after a trailing \n) — keep it.
    this.buf = lines.pop() ?? '';
    return lines.map((l) => l.trim()).filter((l) => l.length > 0);
  }
}

/** True when `value` is a plain (non-array, non-null) object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** True when every element of `value` is a string. */
function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((x) => typeof x === 'string');
}

/**
 * Validate an arbitrary JSON value as a host→sidecar message. Returns null if
 * it isn't one. This is the runtime type gate on the sidecar's stdin — nothing
 * unvalidated flows past here (no `any`). Unknown messages should be logged to
 * stderr and dropped, never crash the sidecar.
 */
export function parseHostToSidecar(value: unknown): HostToSidecar | null {
  if (!isRecord(value)) return null;
  const target = value.session_id === undefined
    ? {}
    : typeof value.session_id === 'string' && value.session_id.length > 0 && value.session_id.length <= 128
      ? { session_id: value.session_id }
      : null;
  if (target === null) return null;
  switch (value.t) {
    case 'hello':
      return typeof value.v === 'number' ? { t: 'hello', v: value.v } : null;
    case 'auth_session':
      return typeof value.access_token === 'string' && value.access_token.length <= 8192 && typeof value.expires_at === 'number' && typeof value.generation === 'number'
        ? { t: 'auth_session', access_token: value.access_token, expires_at: value.expires_at, generation: value.generation }
        : null;
    case 'auth_cleared':
      return { t: 'auth_cleared' };
    case 'open_session':
      return typeof value.session_id === 'string' && typeof value.cwd === 'string' &&
        (value.title === undefined || typeof value.title === 'string')
        ? { t: 'open_session', session_id: value.session_id, cwd: value.cwd, title: value.title }
        : null;
    case 'close_session':
      return typeof value.session_id === 'string' ? { t: 'close_session', session_id: value.session_id } : null;
    case 'focus_session':
      return typeof value.session_id === 'string' ? { t: 'focus_session', session_id: value.session_id } : null;
    case 'release_voice':
      return { t: 'release_voice' };
    case 'talk_key':
      return { t: 'talk_key', ...target };
    case 'ptt_start':
      return { t: 'ptt_start', ...target };
    case 'ptt_stop':
      return { t: 'ptt_stop', ...target };
    case 'lock_start':
      return { t: 'lock_start', ...target };
    case 'lock_stop':
      return { t: 'lock_stop', ...target };
    case 'set_practice':
      return typeof value.on === 'boolean' ? { t: 'set_practice', ...target, on: value.on } : null;
    case 'reset_session':
      return { t: 'reset_session', ...target };
    case 'barge_in':
      return { t: 'barge_in', ...target };
    case 'send_text':
      return typeof value.text === 'string' ? { t: 'send_text', ...target, text: value.text } : null;
    case 'set_model_profile':
      return value.profile === 'fast' || value.profile === 'balanced' || value.profile === 'powerful'
        ? { t: 'set_model_profile', ...target, profile: value.profile }
        : null;
    case 'memory_search':
      return typeof value.query === 'string'
        ? {
            t: 'memory_search',
            query: value.query,
            kind: typeof value.kind === 'string' ? value.kind : undefined,
          }
        : null;
    case 'memory_get':
      return typeof value.id === 'string' ? { t: 'memory_get', id: value.id } : null;
    case 'memory_list':
      return {
        t: 'memory_list',
        filters: isRecord(value.filters) ? value.filters : undefined,
        limit: typeof value.limit === 'number' ? value.limit : undefined,
        cursor: typeof value.cursor === 'string' ? value.cursor : undefined,
      };
    case 'memory_create':
      return isRecord(value.node)
        ? {
            t: 'memory_create',
            node: value.node,
            edges: Array.isArray(value.edges) ? value.edges.filter(isRecord) : undefined,
          }
        : null;
    case 'memory_update':
      return typeof value.id === 'string' && isRecord(value.patch)
        ? { t: 'memory_update', id: value.id, patch: value.patch }
        : null;
    case 'memory_delete':
      return typeof value.id === 'string' ? { t: 'memory_delete', id: value.id } : null;
    case 'memory_pin':
      return typeof value.id === 'string' && typeof value.pinned === 'boolean'
        ? { t: 'memory_pin', id: value.id, pinned: value.pinned }
        : null;
    case 'memory_forget':
      return typeof value.id === 'string' ? { t: 'memory_forget', id: value.id } : null;
    case 'memory_get_stats':
      return { t: 'memory_get_stats' };
    case 'interrupt':
      return { t: 'interrupt', ...target };
    case 'permission':
      return typeof value.approved === 'boolean'
        ? { t: 'permission', ...target, approved: value.approved }
        : null;
    case 'shutdown':
      return { t: 'shutdown' };
    default:
      return null;
  }
}

/** ExecState values accepted by {@link parseSnapshot} (mirror of
 * `ExecState` in `src/protocol/client.ts`). */
const EXEC_STATES = [
  'idle',
  'locked',
  'listening',
  'thinking',
  'acting',
  'narrating',
  'awaiting',
  'error',
] as const;

/** Tool status values accepted by {@link parseSnapshot}. */
const TOOL_STATUSES = ['pending', 'ok', 'failed'] as const;

/** Transcript kinds accepted by {@link parseSnapshot}. */
const TRANSCRIPT_KINDS = ['you', 'exec', 'tool', 'result', 'error', 'system'] as const;

/** Live-host states accepted by {@link parseSnapshot}. */
const LIVE_HOST_STATES = ['idle', 'routing', 'working', 'speaking'] as const;

/** Background task states accepted by {@link parseSnapshot}. */
const TASK_STATES = [
  'queued',
  'running',
  'waiting_for_permission',
  'blocked',
  'completed',
  'cancelled',
  'failed',
] as const;

/** Background task phases accepted by {@link parseSnapshot}. */
const TASK_PHASES = [
  'queued',
  'planning',
  'reading',
  'editing',
  'testing',
  'permission',
  'blocked',
  'done',
] as const;

/** Background task event sources accepted by {@link parseSnapshot}. */
const TASK_EVENT_SOURCES = ['host', 'worker', 'tool', 'permission', 'system'] as const;

/** Worker roles accepted by {@link parseSnapshot}. */
const WORKER_ROLES = ['planner', 'researcher', 'coder', 'reviewer', 'verifier', 'summarizer'] as const;

/** Worker tool policies accepted by {@link parseSnapshot}. */
const WORKER_TOOL_POLICIES = ['read_only', 'write', 'verify', 'no_tools'] as const;

/** Worker reasoning-effort labels accepted by {@link parseSnapshot}. */
const REASONING_EFFORTS = ['low', 'medium', 'high'] as const;

/** Delegation modes accepted by {@link parseSnapshot}. */
const DELEGATION_MODES = ['single_worker', 'multi_worker_candidate'] as const;

/** Merge states accepted by {@link parseSnapshot}. */
const MERGE_STATES = ['idle', 'merging', 'recovering', 'blocked', 'done'] as const;

/** Event types accepted by {@link parseCanonicalEvent} (mirror of
 * `EventType` in `src/core/events.ts`). */
const EVENT_TYPES = [
  'reasoning',
  'tool_call',
  'tool_result',
  'assistant_text_delta',
  'assistant_text_final',
  'assistant_text',
  'turn_start',
  'turn_end',
  'permission_request',
  'error',
  'memory_result',
  'memory_item',
  'memory_list',
  'memory_stats',
  'memory_changed',
] as const;

/** Narrow a value to one of a const list of string literals. */
function oneOf<T extends string>(value: unknown, list: readonly T[]): value is T {
  return typeof value === 'string' && (list as readonly string[]).includes(value);
}

/**
 * Validate an arbitrary JSON value as a full `Snapshot`. Returns null when any
 * field is missing or mistyped — a half-valid snapshot is worse than a dropped
 * one because the host renders it verbatim. Used by the TS test host; the real
 * host validates the same shape in Rust via serde.
 */
export function parseSnapshot(value: unknown): Snapshot | null {
  if (!isRecord(value)) return null;
  if (typeof value.sessionId !== 'string') return null;
  if (!oneOf(value.state, EXEC_STATES)) return null;
  if (typeof value.brain !== 'string') return null;
  if (typeof value.model !== 'string') return null;
  if (typeof value.cwd !== 'string') return null;
  if (typeof value.partial !== 'string') return null;
  if (!(value.error === null || typeof value.error === 'string')) return null;

  // currentTurn: null or a fully-formed CurrentTurn.
  let currentTurn: Snapshot['currentTurn'] = null;
  if (value.currentTurn !== null) {
    const ct = value.currentTurn;
    if (!isRecord(ct)) return null;
    if (typeof ct.turnId !== 'number' || typeof ct.utterance !== 'string') return null;
    if (!Array.isArray(ct.spoken) || !Array.isArray(ct.tools)) return null;
    if (!isStringArray(ct.reasoning)) return null;
    const spoken: SpokenLine[] = [];
    for (const s of ct.spoken) {
      if (!isRecord(s) || typeof s.text !== 'string' || typeof s.divergence !== 'number') {
        return null;
      }
      spoken.push({ text: s.text, divergence: s.divergence });
    }
    const tools: ToolLine[] = [];
    for (const tl of ct.tools) {
      if (
        !isRecord(tl) ||
        typeof tl.id !== 'string' ||
        typeof tl.name !== 'string' ||
        !isRecord(tl.args) ||
        typeof tl.summary !== 'string' ||
        !oneOf(tl.status, TOOL_STATUSES)
      ) {
        return null;
      }
      // raw is deliberately unconstrained (display-only detail payload).
      tools.push({
        id: tl.id,
        name: tl.name,
        args: tl.args,
        summary: tl.summary,
        raw: tl.raw,
        status: tl.status,
      });
    }
    currentTurn = {
      turnId: ct.turnId,
      utterance: ct.utterance,
      spoken,
      tools,
      reasoning: ct.reasoning,
    };
  }

  if (!Array.isArray(value.history)) return null;
  const history: Snapshot['history'] = [];
  for (const h of value.history) {
    if (
      !isRecord(h) ||
      typeof h.turnId !== 'number' ||
      typeof h.utterance !== 'string' ||
      typeof h.actions !== 'number' ||
      typeof h.outcome !== 'string'
    ) {
      return null;
    }
    history.push({ turnId: h.turnId, utterance: h.utterance, actions: h.actions, outcome: h.outcome });
  }

  if (!Array.isArray(value.transcript)) return null;
  const transcript: Snapshot['transcript'] = [];
  for (const row of value.transcript) {
    if (
      !isRecord(row) ||
      typeof row.id !== 'string' ||
      !oneOf(row.kind, TRANSCRIPT_KINDS) ||
      typeof row.label !== 'string' ||
      typeof row.text !== 'string'
    ) {
      return null;
    }
    transcript.push({ id: row.id, kind: row.kind, label: row.label, text: row.text });
  }

  let permission: Snapshot['permission'] = null;
  if (value.permission !== null) {
    const p = value.permission;
    if (
      !isRecord(p) ||
      typeof p.action !== 'string' ||
      typeof p.command !== 'string' ||
      !(p.taskId === undefined || typeof p.taskId === 'string') ||
      !(p.toolCallId === undefined || typeof p.toolCallId === 'string') ||
      !(
        p.risk === undefined ||
        p.risk === 'safe' ||
        p.risk === 'reversible' ||
        p.risk === 'destructive' ||
        p.risk === 'irreversible'
      )
    ) {
      return null;
    }
    permission = {
      action: p.action,
      command: p.command,
      taskId: p.taskId,
      toolCallId: p.toolCallId,
      risk: p.risk,
    };
  }

  let liveHost: Snapshot['liveHost'] = {
    state: 'idle',
    activeTaskId: null,
    lastIntent: null,
    lastSpoken: null,
    delegation: null,
  };
  if (value.liveHost !== undefined) {
    const lh = value.liveHost;
    if (
      !isRecord(lh) ||
      !oneOf(lh.state, LIVE_HOST_STATES) ||
      !(lh.activeTaskId === null || typeof lh.activeTaskId === 'string') ||
      !(lh.lastIntent === null || typeof lh.lastIntent === 'string') ||
      !(lh.lastSpoken === null || typeof lh.lastSpoken === 'string')
    ) {
      return null;
    }
    let delegation: Snapshot['liveHost']['delegation'] = null;
    if (lh.delegation !== undefined && lh.delegation !== null) {
      const d = lh.delegation;
      if (
        !isRecord(d) ||
        !oneOf(d.mode, DELEGATION_MODES) ||
        typeof d.planningRecommended !== 'boolean' ||
        typeof d.confidence !== 'number' ||
        !isStringArray(d.reasons)
      ) {
        return null;
      }
      delegation = {
        mode: d.mode,
        planningRecommended: d.planningRecommended,
        confidence: d.confidence,
        reasons: d.reasons,
      };
    }
    liveHost = {
      state: lh.state,
      activeTaskId: lh.activeTaskId,
      lastIntent: lh.lastIntent,
      lastSpoken: lh.lastSpoken,
      delegation,
    };
  }

  const tasks: Snapshot['tasks'] = [];
  if (value.tasks !== undefined) {
    if (!Array.isArray(value.tasks)) return null;
    for (const task of value.tasks) {
      if (
        !isRecord(task) ||
        typeof task.id !== 'string' ||
        typeof task.title !== 'string' ||
        typeof task.instruction !== 'string' ||
        typeof task.model !== 'string' ||
        !(task.workerRole === undefined || oneOf(task.workerRole, WORKER_ROLES)) ||
        !(
          task.modelAssignment === undefined ||
          (isRecord(task.modelAssignment) &&
            typeof task.modelAssignment.provider === 'string' &&
            typeof task.modelAssignment.model === 'string' &&
            (task.modelAssignment.reasoningEffort === undefined ||
              oneOf(task.modelAssignment.reasoningEffort, REASONING_EFFORTS)))
        ) ||
        !(task.toolPolicy === undefined || oneOf(task.toolPolicy, WORKER_TOOL_POLICIES)) ||
        !oneOf(task.state, TASK_STATES) ||
        !oneOf(task.phase, TASK_PHASES) ||
        typeof task.summary !== 'string' ||
        !(task.detail === undefined || typeof task.detail === 'string') ||
        typeof task.createdAt !== 'number' ||
        typeof task.updatedAt !== 'number'
      ) {
        return null;
      }
      const recentEvents: Snapshot['tasks'][number]['recentEvents'] = [];
      if (task.recentEvents !== undefined) {
        if (!Array.isArray(task.recentEvents)) return null;
        for (const event of task.recentEvents) {
          if (
            !isRecord(event) ||
            typeof event.taskId !== 'string' ||
            !oneOf(event.state, TASK_STATES) ||
            !oneOf(event.phase, TASK_PHASES) ||
            typeof event.summary !== 'string' ||
            typeof event.ts !== 'number' ||
            !(event.detail === undefined || typeof event.detail === 'string') ||
            !(event.source === undefined || oneOf(event.source, TASK_EVENT_SOURCES)) ||
            !(event.toolName === undefined || typeof event.toolName === 'string') ||
            !(event.toolCallId === undefined || typeof event.toolCallId === 'string') ||
            !(event.verification === undefined || typeof event.verification === 'string') ||
            !(event.risk === undefined || typeof event.risk === 'string')
          ) {
            return null;
          }
          recentEvents.push({
            taskId: event.taskId,
            state: event.state,
            phase: event.phase,
            summary: event.summary,
            ts: event.ts,
            detail: event.detail,
            source: event.source,
            toolName: event.toolName,
            toolCallId: event.toolCallId,
            verification: event.verification,
            risk: event.risk,
          });
        }
      }
      const modelAssignment =
        task.modelAssignment === undefined
          ? undefined
          : {
              provider: task.modelAssignment.provider as string,
              model: task.modelAssignment.model as string,
              reasoningEffort: task.modelAssignment.reasoningEffort as
                | NonNullable<Snapshot['tasks'][number]['modelAssignment']>['reasoningEffort']
                | undefined,
            };
      tasks.push({
        id: task.id,
        title: task.title,
        instruction: task.instruction,
        model: task.model,
        workerRole: task.workerRole,
        modelAssignment,
        toolPolicy: task.toolPolicy,
        state: task.state,
        phase: task.phase,
        summary: task.summary,
        detail: task.detail,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
        recentEvents,
      });
    }
  }

  let sessionWorkspace: Snapshot['sessionWorkspace'] = null;
  if (value.sessionWorkspace !== undefined && value.sessionWorkspace !== null) {
    const ws = value.sessionWorkspace;
    if (
      !isRecord(ws) ||
      typeof ws.sessionId !== 'string' ||
      typeof ws.repoRoot !== 'string' ||
      typeof ws.baseBranch !== 'string' ||
      typeof ws.sessionBranch !== 'string' ||
      !(ws.sessionWorktreePath === undefined || typeof ws.sessionWorktreePath === 'string')
    ) {
      return null;
    }
    sessionWorkspace = {
      sessionId: ws.sessionId,
      repoRoot: ws.repoRoot,
      baseBranch: ws.baseBranch,
      sessionBranch: ws.sessionBranch,
      sessionWorktreePath: ws.sessionWorktreePath,
    };
  }

  let merge: Snapshot['merge'] = {
    state: 'idle',
    activeWorkerId: null,
    summary: null,
    userActionRequired: false,
  };
  if (value.merge !== undefined) {
    const m = value.merge;
    if (
      !isRecord(m) ||
      !oneOf(m.state, MERGE_STATES) ||
      !(m.activeWorkerId === null || typeof m.activeWorkerId === 'string') ||
      !(m.summary === null || typeof m.summary === 'string') ||
      typeof m.userActionRequired !== 'boolean'
    ) {
      return null;
    }
    merge = {
      state: m.state,
      activeWorkerId: m.activeWorkerId,
      summary: m.summary,
      userActionRequired: m.userActionRequired,
    };
  }

  let memoryActivity: Snapshot['memoryActivity'] = {
    lastWrite: null,
    lastRead: null,
    usedNotes: 0,
  };
  if (value.memoryActivity !== undefined) {
    const memory = value.memoryActivity;
    if (
      !isRecord(memory) ||
      !(memory.lastWrite === null || typeof memory.lastWrite === 'string') ||
      !(memory.lastRead === null || typeof memory.lastRead === 'string') ||
      typeof memory.usedNotes !== 'number'
    ) {
      return null;
    }
    memoryActivity = {
      lastWrite: memory.lastWrite,
      lastRead: memory.lastRead,
      usedNotes: memory.usedNotes,
    };
  }

  return {
    sessionId: value.sessionId,
    state: value.state,
    brain: value.brain,
    model: value.model,
    cwd: value.cwd,
    partial: value.partial,
    currentTurn,
    history,
    transcript,
    liveHost,
    tasks,
    sessionWorkspace,
    merge,
    memoryActivity,
    permission,
    error: value.error,
  };
}

/**
 * Validate an arbitrary JSON value as a `CanonicalEvent`. Payload contents are
 * NOT deep-validated per type (payload shapes live with the event constructors
 * in `src/core/events.ts`); only the envelope is checked so an unknown payload
 * field can never take the host offline.
 */
export function parseCanonicalEvent(value: unknown): CanonicalEvent | null {
  if (!isRecord(value)) return null;
  if (!oneOf(value.type, EVENT_TYPES)) return null;
  if (!isRecord(value.payload)) return null;
  if (typeof value.sessionId !== 'string') return null;
  if (typeof value.turnId !== 'number') return null;
  if (typeof value.seq !== 'number') return null;
  if (typeof value.brain !== 'string') return null;
  if (!(value.phase === 'intent' || value.phase === 'confirmed')) return null;
  if (typeof value.ts !== 'number') return null;
  if (!isRecord(value.meta)) return null;
  return {
    type: value.type,
    payload: value.payload,
    sessionId: value.sessionId,
    turnId: value.turnId,
    seq: value.seq,
    brain: value.brain,
    phase: value.phase,
    ts: value.ts,
    meta: value.meta,
  };
}

/**
 * Validate an arbitrary JSON value as a sidecar→host message. Returns null if
 * it isn't one. The real host does this in Rust; TS tests use it to assert on
 * exactly what a sidecar wrote.
 */
export function parseSidecarToHost(value: unknown): SidecarToHost | null {
  if (!isRecord(value)) return null;
  switch (value.t) {
    case 'ready':
      if (
        typeof value.v === 'number' &&
        (value.session_id === undefined || typeof value.session_id === 'string') &&
        typeof value.voice_ok === 'boolean' &&
        typeof value.engine_ok === 'boolean' &&
        typeof value.brain === 'string' &&
        typeof value.model === 'string'
      ) {
        return {
          t: 'ready',
          v: value.v,
          ...(typeof value.session_id === 'string' ? { session_id: value.session_id } : {}),
          voice_ok: value.voice_ok,
          engine_ok: value.engine_ok,
          brain: value.brain,
          model: value.model,
        };
      }
      return null;
    case 'snapshot': {
      const snapshot = parseSnapshot(value.snapshot);
      return snapshot === null || typeof value.session_id !== 'string'
        ? null
        : { t: 'snapshot', session_id: value.session_id, snapshot };
    }
    case 'event': {
      const event = parseCanonicalEvent(value.event);
      return event === null || typeof value.session_id !== 'string'
        ? null
        : { t: 'event', session_id: value.session_id, event };
    }
    case 'level':
      return typeof value.v === 'number' ? { t: 'level', v: value.v } : null;
    case 'queue_state':
      return typeof value.session_id === 'string' && typeof value.queued === 'boolean'
        ? { t: 'queue_state', session_id: value.session_id, queued: value.queued }
        : null;
    case 'fatal':
      return typeof value.message === 'string' ? { t: 'fatal', message: value.message } : null;
    case 'auth_token_required':
      return typeof value.min_validity_seconds === 'number' && typeof value.observed_generation === 'number'
        ? { t: 'auth_token_required', min_validity_seconds: value.min_validity_seconds, observed_generation: value.observed_generation }
        : null;
    default:
      return null;
  }
}
