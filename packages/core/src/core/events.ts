/**
 * Canonical event schema — THE KEYSTONE (PRD §6.1; TS UI guide §5.1).
 *
 * The single contract that trace logging, replay/eval narration, live-host task
 * projection, and every brain adapter agree on. Everything depends on this
 * module; it has no internal deps.
 *
 * The `phase` field is the faithfulness backbone: replay/eval narration and
 * Live Host summaries may only assert an action as *done* when a `confirmed`
 * event backs it. See `core/faithfulness.ts`.
 */

import { randomUUID } from 'node:crypto';

export type EventType =
  | 'reasoning'
  | 'tool_call'
  | 'tool_result'
  | 'assistant_text_delta'
  | 'assistant_text_final'
  | 'assistant_text'
  | 'turn_start'
  | 'turn_end'
  | 'permission_request'
  | 'error'
  | 'memory_result'
  | 'memory_item'
  | 'memory_list'
  | 'memory_stats'
  | 'memory_changed';

/** `intent` = the brain *wants* to act. `confirmed` = the actuator did it. */
export type Phase = 'intent' | 'confirmed';

/** Reversibility a tool declares about itself, mirrored onto the wire so a
 * client can label the prompt. Same values as `ToolSpec.risk`. */
export type Risk = 'safe' | 'reversible' | 'irreversible';

export interface CanonicalEvent {
  type: EventType;
  payload: Record<string, unknown>;
  sessionId: string;
  turnId: number;
  seq: number;
  brain: string;
  phase: Phase;
  ts: number;
  meta: Record<string, unknown>;
}

export interface NewEvent {
  type: EventType;
  payload: Record<string, unknown>;
  sessionId: string;
  turnId: number;
  seq: number;
  brain: string;
  phase?: Phase;
  ts?: number;
  meta?: Record<string, unknown>;
}

export function makeEvent(e: NewEvent): CanonicalEvent {
  return {
    type: e.type,
    payload: e.payload,
    sessionId: e.sessionId,
    turnId: e.turnId,
    seq: e.seq,
    brain: e.brain,
    phase: e.phase ?? 'confirmed',
    ts: e.ts ?? Date.now() / 1000,
    meta: e.meta ?? {},
  };
}

// --- payload constructors -------------------------------------------------
// Thin helpers so adapters and tests build correct payloads without typos.

export function reasoning(text: string): Record<string, unknown> {
  return { text };
}

export function toolCall(
  name: string,
  args: Record<string, unknown>,
  toolCallId: string,
): Record<string, unknown> {
  return { name, args, toolCallId };
}

export function toolResult(
  toolCallId: string,
  ok: boolean,
  summary = '',
  raw: unknown = null,
): Record<string, unknown> {
  return { toolCallId, ok, summary, raw };
}

export function assistantText(text: string): Record<string, unknown> {
  return { text };
}

export function assistantTextDelta(text: string): Record<string, unknown> {
  return { text };
}

export function assistantTextFinal(text: string): Record<string, unknown> {
  return { text };
}

export function permissionRequest(
  toolCallId: string,
  action: string,
  command: string,
  risk: Risk,
): Record<string, unknown> {
  return { toolCallId, action, command, risk };
}

export function errorPayload(message: string, recoverable = true): Record<string, unknown> {
  return { message, recoverable };
}

export function newSessionId(): string {
  return randomUUID();
}

/** Monotonic event index within a session (PRD §6.1 `seq`). */
export class SeqCounter {
  private n: number;
  constructor(start = 0) {
    this.n = start;
  }
  next(): number {
    return this.n++;
  }
}
