/**
 * WorkerEventArbiter — converts worker/task event bursts into Live Host speech
 * intents.
 *
 * Background workers may eventually emit events at the same time. This module
 * is the single policy point that suppresses noisy progress, prioritizes urgent
 * states, and marks which outcomes deserve a Live Host model-authored spoken
 * update. Data flow:
 * TaskSupervisor events -> WorkerEventArbiter -> LiveHostRuntime -> SpeechScheduler.
 */

import type { SpeechJobOptions } from '../core/speechScheduler.js';
import type { BackgroundWorkerTaskEvent } from '../workers/task.js';
import type { TaskSnapshot } from '../workers/taskSupervisor.js';

/** One task event plus its latest task snapshot. */
export interface WorkerEventEnvelope {
  event: BackgroundWorkerTaskEvent;
  task: TaskSnapshot;
}

export interface WorkerArbiterContext {
  /** A Live Host cancel confirmation already spoke for this task. */
  suppressCancelledTaskId?: string | null;
}

/** Speech intent produced by the arbiter. `visualOnly` means update UI only. */
export interface WorkerSpeechIntent extends SpeechJobOptions {
  line: null;
  taskId?: string;
  reason: 'permission' | 'blocker' | 'result' | 'aggregate' | 'progress';
  visualOnly?: boolean;
}

/** Deterministic worker event arbitration for one event or a short burst. */
export class WorkerEventArbiter {
  arbitrate(
    envelopes: readonly WorkerEventEnvelope[],
    context: WorkerArbiterContext = {},
  ): WorkerSpeechIntent[] {
    const events = envelopes.filter((envelope) => !this.shouldSuppress(envelope, context));
    if (events.length === 0) return [];

    const permissions = events.filter(({ event }) => event.state === 'waiting_for_permission');
    if (permissions.length > 0) return [this.permissionIntent(permissions)];

    const blockers = events.filter(({ event }) => event.state === 'blocked' || event.state === 'failed');
    if (blockers.length > 0) return [this.blockerIntent(blockers)];

    const terminal = events.filter(({ event }) => event.state === 'completed');
    if (terminal.length > 0) return [this.resultIntent(terminal)];

    const cancelled = events.filter(({ event }) => event.state === 'cancelled');
    if (cancelled.length > 0) return [this.progressIntent(cancelled)];

    return [
      {
        kind: 'host_progress',
        line: null,
        reason: 'progress',
        visualOnly: true,
        stalePolicy: 'drop',
        cooldownMs: 10_000,
      },
    ];
  }

  private shouldSuppress(
    { event }: WorkerEventEnvelope,
    context: WorkerArbiterContext,
  ): boolean {
    return event.state === 'cancelled' && event.taskId === context.suppressCancelledTaskId;
  }

  private permissionIntent(events: readonly WorkerEventEnvelope[]): WorkerSpeechIntent {
    // The kernel confirmation seam owns the audible permission prompt. The
    // arbiter still returns an intent so UI/protocol layers can treat permission
    // as the highest-priority worker state without causing duplicate speech.
    return {
      kind: 'permission',
      line: null,
      reason: 'permission',
      visualOnly: true,
      stalePolicy: 'drop',
      dedupeKey: this.aggregateDedupeKey(events, 'permission'),
    };
  }

  private blockerIntent(events: readonly WorkerEventEnvelope[]): WorkerSpeechIntent {
    if (events.length > 1) {
      return {
        kind: 'worker_blocker',
        line: null,
        reason: 'aggregate',
        stalePolicy: 'keep_if_terminal',
        dedupeKey: this.aggregateDedupeKey(events, 'blocker'),
      };
    }
    const envelope = events[0];
    return {
      kind: 'worker_blocker',
      line: null,
      taskId: envelope.task.id,
      reason: 'blocker',
      stalePolicy: 'keep_if_terminal',
      dedupeKey: `task:${envelope.task.id}:blocker`,
    };
  }

  private resultIntent(events: readonly WorkerEventEnvelope[]): WorkerSpeechIntent {
    if (events.length > 1) {
      return {
        kind: 'worker_result',
        line: null,
        reason: 'aggregate',
        stalePolicy: 'keep_if_terminal',
        dedupeKey: this.aggregateDedupeKey(events, 'result'),
      };
    }
    const envelope = events[0];
    return {
      kind: 'worker_result',
      line: null,
      taskId: envelope.task.id,
      reason: 'result',
      stalePolicy: 'keep_if_terminal',
      dedupeKey: `task:${envelope.task.id}:result`,
    };
  }

  private progressIntent(events: readonly WorkerEventEnvelope[]): WorkerSpeechIntent {
    if (events.length > 1) {
      return {
        kind: 'host_progress',
        line: null,
        reason: 'aggregate',
        stalePolicy: 'drop',
        dedupeKey: this.aggregateDedupeKey(events, 'progress'),
        cooldownMs: 5_000,
      };
    }
    const envelope = events[0];
    return {
      kind: 'host_progress',
      line: null,
      taskId: envelope.task.id,
      reason: 'progress',
      stalePolicy: 'drop',
      dedupeKey: `task:${envelope.task.id}:progress`,
      cooldownMs: 5_000,
    };
  }

  private aggregateDedupeKey(
    events: readonly WorkerEventEnvelope[],
    reason: WorkerSpeechIntent['reason'],
  ): string {
    return `tasks:${reason}:${events.map(({ task }) => task.id).sort().join(',')}`;
  }
}
