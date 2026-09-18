/**
 * Turn settlement policy for the Harness Host.
 *
 * Feature: `planning/features/2026-09-17-turn-settlement-invariant.md`.
 * Decision: `planning/decisions/2026-09-17-turn-settlement-and-hitl-authority.md`.
 *
 * The invariant this file exists to protect: **every admitted turn settles to
 * exactly one terminal state.** A turn that is admitted (`session.send`) but
 * never settled leaves a conversation stuck at `working` forever, with an
 * unusable composer - the exact forensic failure this feature was written for.
 *
 * Settlement has two writers, and the split is deliberate:
 *
 * ```text
 *   PRIMARY (the adapter)                 BACKSTOP (the host)
 *   ---------------------                 -------------------
 *   normal completion, interrupt, error   every path that retires or loses a binding
 *   process death (adapter's onClose)      while a turn is still open
 *   emits a real `turn` terminal event     -> synthesize one terminal event
 * ```
 *
 * These helpers are intentionally pure: they make the decision, they do not
 * perform it. The host owns the session map and the pipe, so it performs the
 * emit; keeping the policy here lets it be unit-tested without a transport, and
 * keeps `host.ts` from growing another branch of lifecycle logic inline.
 *
 * Why the host never settles from `phase_changed`: a coalesced `phase` frame can
 * overtake the durable `turn` terminal that precedes it, so reacting to phase
 * would race and mislabel ordinary turns. Settlement therefore keys off real
 * `turn` events and off the discrete `session.close` operation the host itself
 * controls - never off the phase stream.
 */

import type { HarnessEvent } from './protocol.js';

/**
 * The turn a binding is tracking, from the host's point of view.
 *
 * `nativeTurnId` is captured from the adapter's `turn started` so a synthesized
 * terminal can carry the real native identity rather than an invented one.
 * The host clears `activeTurn` on settlement. That is the single-writer latch:
 * every later terminal, real or synthesized, is a no-op.
 */
export interface ActiveTurnState {
  readonly execTurnId: string;
  nativeTurnId: string | null;
  /** The Host's observed wall clock, never a vendor-supplied timestamp. */
  readonly startedAt: number;
  lastProgressAt: number;
  /** User decision requests deliberately suspend the silence deadline only. */
  waitingForUser: boolean;
}

/** A fresh active-turn record for a newly admitted turn. */
export function beginTurnState(execTurnId: string, now: number): ActiveTurnState {
  return {
    execTurnId,
    nativeTurnId: null,
    startedAt: now,
    lastProgressAt: now,
    waitingForUser: false,
  };
}

/** Only accepted non-coalesced work refreshes the silence deadline. */
export function recordTurnProgress(active: ActiveTurnState, now: number): void {
  active.lastProgressAt = Math.max(active.lastProgressAt, now);
}

export function waitForUser(active: ActiveTurnState): void {
  active.waitingForUser = true;
}

export function resumeAfterUserInput(active: ActiveTurnState, now: number): void {
  active.waitingForUser = false;
  recordTurnProgress(active, now);
}

export interface TurnWatchdogPolicy {
  readonly idleTimeoutMs: number;
  readonly ceilingMs: number;
}

/** A user-paced request may outlast idle time, but never an explicit hard ceiling. */
export function watchdogExpired(
  active: ActiveTurnState,
  now: number,
  policy: TurnWatchdogPolicy,
): boolean {
  if (now - active.startedAt >= policy.ceilingMs) return true;
  return !active.waitingForUser && now - active.lastProgressAt >= policy.idleTimeoutMs;
}

/** The native turn id to stamp on a synthesized terminal, real when known. */
export function nativeTurnIdForSynthesis(active: ActiveTurnState): string {
  return active.nativeTurnId ?? `exec-turn:${active.execTurnId}`;
}

/**
 * The host backstop's terminal event for a turn abandoned by a binding teardown.
 *
 * The status is `interrupted`, not `failed`: a user closing or unbinding a
 * conversation stopped the work on purpose, and it never reached a genuine
 * error. The event id is deterministic and turn-scoped so a duplicate can never
 * be admitted twice by the ledger.
 */
export type SynthesizedTurnTerminal = 'interrupted' | 'failed';

export type TurnSettlementReason =
  | 'session_closed'
  | 'interrupted'
  | 'dispatch_failed'
  | 'process_exit'
  | 'stream_error'
  | 'idle_return'
  | 'binding_quarantined'
  | 'host_shutdown'
  | 'watchdog_expired';

/**
 * The common terminal projection for every Host-owned failure or cancellation
 * path. `reason` is deliberately a closed, payload-free diagnostic token.
 */
export function synthesizedTurnSettlement(
  active: ActiveTurnState,
  terminal: SynthesizedTurnTerminal,
  reason: TurnSettlementReason,
): {
  readonly eventId: string;
  readonly event: Extract<HarnessEvent, { kind: 'turn' }>;
} {
  return {
    eventId: `settle:${active.execTurnId}:${reason}`,
    event: {
      kind: 'turn',
      nativeTurnId: nativeTurnIdForSynthesis(active),
      status: terminal,
    },
  };
}

/** Compatibility name for the explicit user-driven close path. */
export function abandonedTurnSettlement(active: ActiveTurnState): {
  readonly eventId: string;
  readonly event: Extract<HarnessEvent, { kind: 'turn' }>;
} {
  return synthesizedTurnSettlement(active, 'interrupted', 'session_closed');
}
