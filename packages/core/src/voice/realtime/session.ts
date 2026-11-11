/**
 * Realtime session rollover.
 *
 * Feature: 2026-07-27-realtime-voice-host (T11).
 * Decision: planning/decisions/2026-07-27-realtime-voice-host-seam.md, item 13.
 *
 * A realtime session has two hard limits that are not the cost ceiling (there
 * is none): the client secret expires, and the context window fills. Both are
 * solved the same way - open a fresh session and rebuild its starting context
 * deterministically from SQLite, then keep going. The rebuild is a pure
 * function of durable state and primes the new session with `seed`, so a
 * rollover makes no model inference call and loses no task state. Lineage is
 * recorded in `realtime_sessions` so a multi-hour conversation is one auditable
 * chain of sessions.
 */

import type { RealtimeHost, RealtimeHostHandlers } from '../realtimeHost.js';

/** The minimum task shape the snapshot needs. Kept structural so it accepts a
 * TaskSnapshot without importing the supervisor. */
export interface RolloverTask {
  id: string;
  title: string;
  state: string;
  phase: string;
  summary?: string;
}

export interface RolloverTranscriptLine {
  role: 'user' | 'assistant';
  text: string;
}

/** Everything the rebuild reads, all of it durable in SQLite. */
export interface RolloverState {
  tasks: readonly RolloverTask[];
  /** Recent conversation lines, oldest first. The caller bounds the count. */
  transcript: readonly RolloverTranscriptLine[];
}

const TERMINAL = new Set(['completed', 'cancelled', 'failed']);

/**
 * Rebuild the seed context for a new session. Pure and deterministic: same
 * durable state in, same string out, no model call. Terminal tasks are omitted
 * because a fresh session only needs the live board and the recent thread.
 */
export function buildRolloverSnapshot(state: RolloverState): string {
  const live = state.tasks.filter((t) => !TERMINAL.has(t.state));
  const lines: string[] = [
    'This voice session is a continuation of an ongoing conversation. Context restored from durable state; do not greet the user again.',
  ];

  if (live.length > 0) {
    lines.push('', 'Tasks currently in flight:');
    for (const t of live) {
      const detail = t.summary?.trim() ? ` - ${t.summary.trim()}` : '';
      lines.push(`- [${t.id}] "${t.title}" (${t.state}/${t.phase})${detail}`);
    }
  } else {
    lines.push('', 'No background tasks are in flight.');
  }

  if (state.transcript.length > 0) {
    lines.push('', 'Recent conversation:');
    for (const line of state.transcript) {
      lines.push(`${line.role === 'user' ? 'User' : 'You'}: ${line.text}`);
    }
  }

  return lines.join('\n');
}

/** One session's identity and lineage, persisted to `realtime_sessions`. */
export interface RealtimeSessionRecord {
  id: string;
  predecessorId: string | null;
  provider: string;
  model: string;
  voice: string;
  surface: 'console' | 'ambient';
  startedAt: number;
  authGeneration?: number;
}

export type RolloverReason = 'secret_expiry' | 'context_limit' | 'transport_lost' | 'shutdown';

export interface SessionManagerDeps {
  /** Create a fresh, unconnected host for a new session. */
  makeHost(): RealtimeHost;
  /** Read the current durable state for a rebuild. No model call. */
  loadState(): Promise<RolloverState> | RolloverState;
  /** Persist a new session row (with predecessor link). */
  onSessionStarted(record: RealtimeSessionRecord): void;
  /** Mark the previous session ended with a reason. */
  onSessionEnded(id: string, reason: RolloverReason): void;
  newId(): string;
  now(): number;
  meta: Omit<RealtimeSessionRecord, 'id' | 'predecessorId' | 'startedAt'>;
}

/**
 * Owns the live host and the rollover sequence. The audio path talks to
 * `manager.host`; when a session ends, the manager transparently opens the next
 * one and restores context, and the caller keeps using `manager.host`.
 */
export class RealtimeSessionManager {
  private readonly deps: SessionManagerDeps;
  private handlers: RealtimeHostHandlers = {};
  private currentHost: RealtimeHost | null = null;
  private currentId: string | null = null;
  private closing = false;
  private opening: Promise<void> | null = null;
  /** How many model inference-eliciting calls the manager itself made during
   * rollover. Must stay zero: rollover restores context, it does not prompt. */
  modelCallsDuringRollover = 0;

  constructor(deps: SessionManagerDeps) {
    this.deps = deps;
  }

  get host(): RealtimeHost {
    if (!this.currentHost) throw new Error('session manager not started');
    return this.currentHost;
  }
  get sessionId(): string | null {
    return this.currentId;
  }

  /** Start the first session. */
  async start(handlers: RealtimeHostHandlers): Promise<void> {
    this.handlers = handlers;
    await this.open(null);
  }

  /**
   * Roll the session over: end the current one, open a successor, and restore
   * context from durable state with no model call.
   */
  async rollover(reason: RolloverReason): Promise<void> {
    const previous = this.currentId;
    const previousHost = this.currentHost;
    // Rebuild the seed before tearing down, from durable state only.
    const state = await this.deps.loadState();
    if (this.closing) return;
    const snapshot = buildRolloverSnapshot(state);

    if (previous) this.deps.onSessionEnded(previous, reason);
    await previousHost?.close();

    await this.open(previous);
    // Prime the successor with context. seed() adds history without a response,
    // so no inference happens here.
    this.currentHost!.seed(snapshot);
  }

  async close(): Promise<void> {
    this.closing = true;
    await this.opening?.catch(() => undefined);
    if (this.currentId) this.deps.onSessionEnded(this.currentId, 'shutdown');
    await this.currentHost?.close();
    this.currentHost = null;
    this.currentId = null;
  }

  private open(predecessorId: string | null): Promise<void> {
    const opening = this.openOnce(predecessorId);
    this.opening = opening;
    return opening.finally(() => { if (this.opening === opening) this.opening = null; });
  }

  private async openOnce(predecessorId: string | null): Promise<void> {
    if (this.closing) return;
    const id = this.deps.newId();
    const host = this.deps.makeHost();
    await host.connect(this.handlers);
    if (this.closing) {
      await host.close();
      return;
    }
    this.currentHost = host;
    this.currentId = id;
    this.deps.onSessionStarted({
      id,
      predecessorId,
      startedAt: this.deps.now(),
      ...this.deps.meta,
    });
  }
}
