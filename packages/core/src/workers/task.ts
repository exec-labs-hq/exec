/**
 * Background worker task prompt contracts.
 *
 * `TaskSupervisor`, `BackgroundWorkerRunner`, and prompt builders share these
 * types when launching and updating deep work performed by flagship models.
 * This file keeps the stable data shape separate from queue and kernel
 * execution logic.
 */

import type {
  WorkerModelAssignment,
  WorkerRole,
  WorkerToolPolicy,
} from './modelRouter.js';

/** Lifecycle states for deep worker tasks. */
export type BackgroundWorkerTaskState =
  | 'queued'
  | 'running'
  | 'waiting_for_permission'
  | 'blocked'
  | 'completed'
  | 'cancelled'
  | 'failed';

/** User-visible phase for a background task. */
export type BackgroundWorkerTaskPhase =
  | 'queued'
  | 'planning'
  | 'reading'
  | 'editing'
  | 'testing'
  | 'permission'
  | 'blocked'
  | 'done';

/** The action a worker is being asked to perform. */
export interface BackgroundWorkerTaskSpec {
  id: string;
  title: string;
  instruction: string;
  /** Provider/model string shown in traces and future UI. */
  model: string;
  /** Future worker role for pluggable model routing. */
  workerRole?: WorkerRole;
  /** Future concrete model/provider assignment for this worker. */
  modelAssignment?: WorkerModelAssignment;
  /** Future tool policy used by worker pool/resource planning. */
  toolPolicy?: WorkerToolPolicy;
  /** Optional user utterance that created or last modified the task. */
  sourceUtterance?: string;
}

/** Runtime context injected into a worker prompt. */
export interface BackgroundWorkerPromptContext {
  cwd: string;
  approvalMode: string;
  activeTaskIds?: readonly string[];
  memoryContext?: string;
  constraints?: readonly string[];
}

/** Structured event shape emitted upward by future background workers. */
export interface BackgroundWorkerTaskEvent {
  taskId: string;
  state: BackgroundWorkerTaskState;
  phase: BackgroundWorkerTaskPhase;
  summary: string;
  ts: number;
  detail?: string;
  source?: 'host' | 'worker' | 'tool' | 'permission' | 'system';
  toolName?: string;
  toolCallId?: string;
  verification?: string;
  risk?: string;
}

/** What type of spoken line the speech formatter should produce. */
export type SpeechFormatPurpose =
  | 'backchannel'
  | 'progress'
  | 'clarification'
  | 'permission'
  | 'final_result'
  | 'blocker'
  | 'error';
