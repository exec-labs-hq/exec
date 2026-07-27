/**
 * Live host intent contracts.
 *
 * The Live Host is the real-time conversation layer that sits between
 * `DialogueController` and future background workers. This file defines the
 * small, deterministic decision shape that orchestration can trust after a
 * model classifies a user utterance. It owns no model calls and starts no work.
 */

import type { DelegationClassification } from './delegationClassifier.js';

/** High-level meaning of a user utterance while Exec is live. */
export type LiveHostIntent =
  | 'new_task'
  | 'modify_task'
  | 'cancel_task'
  | 'answer_permission'
  | 'direct_answer'
  | 'quick_action'
  | 'clarify'
  | 'side_question'
  | 'keep_listening'
  | 'stop_speaking';

/** Background task state as the Live Host sees it. */
export type LiveHostTaskState =
  | 'queued'
  | 'running'
  | 'waiting_for_permission'
  | 'blocked'
  | 'completed'
  | 'cancelled'
  | 'failed';

/** Compact task summary injected into the Live Host decision prompt. */
export interface LiveHostTaskSummary {
  id: string;
  title: string;
  state: LiveHostTaskState;
  progress?: string;
}

/** Pending permission summary injected into the Live Host decision prompt. */
export interface LiveHostPermissionSummary {
  taskId?: string;
  action: string;
  command: string;
  risk: 'safe' | 'destructive' | 'irreversible';
}

/** Conversation state relevant to real-time host routing. */
export interface LiveHostConversationState {
  mode: 'idle' | 'listening' | 'speaking' | 'working' | 'awaiting_permission';
  activeTaskId?: string;
  activeTasks: readonly LiveHostTaskSummary[];
  pendingPermission?: LiveHostPermissionSummary;
}

/** Normalized model decision consumed by future orchestration. */
export interface LiveHostDecision {
  intent: LiveHostIntent;
  /** Confidence from 0..1. Low confidence should usually trigger clarify. */
  confidence: number;
  /** Existing task to modify/cancel/answer for, when applicable. */
  taskId?: string;
  /** One short line the host may speak immediately. */
  spoken?: string;
  /** Instruction text to pass to a background worker. */
  workerInstruction?: string;
  /** Permission answer when intent is answer_permission. */
  permissionApproved?: boolean;
  /** True when a worker should start or change. */
  needsWorker?: boolean;
  /** True when the foreground kernel should handle a short tool-backed action. */
  needsQuickAction?: boolean;
  /** Fast simple/complex classification for future worker-pool delegation. */
  delegation?: DelegationClassification;
}

export const LIVE_HOST_INTENTS: readonly LiveHostIntent[] = [
  'new_task',
  'modify_task',
  'cancel_task',
  'answer_permission',
  'direct_answer',
  'quick_action',
  'clarify',
  'side_question',
  'keep_listening',
  'stop_speaking',
];

/** Validate unknown JSON from a model into the orchestration-safe shape. */
export function parseLiveHostDecision(value: unknown): LiveHostDecision | null {
  if (!isRecord(value)) return null;
  if (!isLiveHostIntent(value.intent)) return null;
  const confidence = boundedConfidence(value.confidence);
  if (confidence === null) return null;

  const decision: LiveHostDecision = {
    intent: value.intent,
    confidence,
  };
  if (typeof value.taskId === 'string' && value.taskId.trim()) {
    decision.taskId = value.taskId.trim();
  }
  if (typeof value.spoken === 'string' && value.spoken.trim()) {
    decision.spoken = compactLine(value.spoken, 160);
  }
  if (typeof value.workerInstruction === 'string' && value.workerInstruction.trim()) {
    decision.workerInstruction = compactLine(value.workerInstruction, 800);
  }
  if (typeof value.permissionApproved === 'boolean') {
    decision.permissionApproved = value.permissionApproved;
  }
  if (typeof value.needsWorker === 'boolean') {
    decision.needsWorker = value.needsWorker;
  }
  if (typeof value.needsQuickAction === 'boolean') {
    decision.needsQuickAction = value.needsQuickAction;
  }
  return decision;
}

function isLiveHostIntent(value: unknown): value is LiveHostIntent {
  return typeof value === 'string' && LIVE_HOST_INTENTS.includes(value as LiveHostIntent);
}

function boundedConfidence(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(1, value));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function compactLine(value: string, max: number): string {
  const line = value.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 3)}...` : line;
}
