/**
 * Client protocol — the seam between vox core and every client (PLAN §1, §3).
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
export type VoxState =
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

/** A line vox spoke aloud; divergence is the faithfulness score (0 = the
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
}

/** One completed turn, compressed for the history strip. */
export interface HistoryItem {
  turnId: number;
  utterance: string;
  actions: number;
  outcome: string;
}

/** A finalized line in the scrollable transcript (rendered once via <Static>). */
export type TranscriptKind = 'you' | 'vox' | 'tool' | 'result' | 'error' | 'system';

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
  state: VoxState;
  brain: string;
  /** resolved brain model id (e.g. shown in the composer) — clients must read
   * it here, never from kernel internals. */
  model: string;
  cwd: string;
  partial: string;
  currentTurn: CurrentTurn | null;
  history: HistoryItem[];
  /** full scrollable conversation: user, vox, tool calls + results, errors. */
  transcript: TranscriptItem[];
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
   * `said` is what the user said over vox, kept for the trace. */
  interrupt(said?: string): Promise<void>;
  /** Resolve the pending `awaiting` permission (no-op when none is open). */
  respondPermission(approved: boolean): void;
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
