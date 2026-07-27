/**
 * TaskSupervisor — background task lifecycle state for Exec.
 *
 * This is the core layer that lets the Live Host talk about work without
 * coupling conversation epochs to long-running worker jobs. It owns task ids,
 * state transitions, progress events, and a small subscriber surface. Worker
 * runners claim queued tasks from this module and drive the transitions while
 * the Live Host keeps routing user input.
 */

import type {
  BackgroundWorkerTaskEvent,
  BackgroundWorkerTaskPhase,
  BackgroundWorkerTaskSpec,
  BackgroundWorkerTaskState,
} from './task.js';
import type {
  WorkerModelAssignment,
  WorkerRole,
  WorkerToolPolicy,
} from './modelRouter.js';

const MAX_RECENT_EVENTS = 8;

/** One tracked background task. */
export interface BackgroundWorkerTask {
  spec: BackgroundWorkerTaskSpec;
  state: BackgroundWorkerTaskState;
  phase: BackgroundWorkerTaskPhase;
  summary: string;
  detail?: string;
  createdAt: number;
  updatedAt: number;
  events: BackgroundWorkerTaskEvent[];
}

/** Input for creating a background task. */
export interface StartTaskInput {
  title: string;
  instruction: string;
  model: string;
  workerRole?: WorkerRole;
  modelAssignment?: WorkerModelAssignment;
  toolPolicy?: WorkerToolPolicy;
  sourceUtterance?: string;
}

/** Compact task state projected to clients. */
export interface TaskSnapshot {
  id: string;
  title: string;
  instruction: string;
  model: string;
  workerRole?: WorkerRole;
  modelAssignment?: WorkerModelAssignment;
  toolPolicy?: WorkerToolPolicy;
  state: BackgroundWorkerTaskState;
  phase: BackgroundWorkerTaskPhase;
  summary: string;
  detail?: string;
  createdAt: number;
  updatedAt: number;
  recentEvents: BackgroundWorkerTaskEvent[];
}

type TaskSubscriber = (tasks: readonly TaskSnapshot[]) => void;
type TaskEventSubscriber = (event: BackgroundWorkerTaskEvent, task: TaskSnapshot) => void;

/** In-memory task registry and lifecycle coordinator for worker tasks. */
export class TaskSupervisor {
  private tasks = new Map<string, BackgroundWorkerTask>();
  private subscribers = new Set<TaskSubscriber>();
  private eventSubscribers = new Set<TaskEventSubscriber>();
  private nextId = 1;

  /** Current task list in creation order. */
  snapshot(): TaskSnapshot[] {
    return [...this.tasks.values()].map(toSnapshot);
  }

  /** Look up one task by id. */
  get(id: string): TaskSnapshot | null {
    const task = this.tasks.get(id);
    return task ? toSnapshot(task) : null;
  }

  /** Return the oldest queued task, if any runner can claim work. */
  nextQueued(): TaskSnapshot | null {
    for (const task of this.tasks.values()) {
      if (task.state === 'queued') return toSnapshot(task);
    }
    return null;
  }

  /** Subscribe to task list changes; first callback is immediate. */
  subscribe(cb: TaskSubscriber): () => void {
    this.subscribers.add(cb);
    cb(this.snapshot());
    return () => this.subscribers.delete(cb);
  }

  /** Subscribe to material task transitions. Unlike `subscribe`, this does not
   * replay existing state; callers only see future lifecycle changes. */
  subscribeEvents(cb: TaskEventSubscriber): () => void {
    this.eventSubscribers.add(cb);
    return () => this.eventSubscribers.delete(cb);
  }

  /** Create a queued task. Worker execution is intentionally not started here. */
  start(input: StartTaskInput): BackgroundWorkerTask {
    const now = Date.now();
    const id = `task-${this.nextId++}`;
    const task: BackgroundWorkerTask = {
      spec: {
        id,
        title: input.title,
        instruction: input.instruction,
        model: input.model,
        workerRole: input.workerRole,
        modelAssignment: input.modelAssignment,
        toolPolicy: input.toolPolicy,
        sourceUtterance: input.sourceUtterance,
      },
      state: 'queued',
      phase: 'queued',
      summary: 'queued',
      createdAt: now,
      updatedAt: now,
      events: [],
    };
    task.events.push(eventFor(task, 'queued'));
    this.tasks.set(id, task);
    this.publish();
    return cloneTask(task);
  }

  /** Amend an existing task instruction and mark it ready to be picked up. */
  modify(id: string, instruction: string, sourceUtterance?: string): BackgroundWorkerTask | null {
    const task = this.tasks.get(id);
    if (!task) return null;
    task.spec = {
      ...task.spec,
      instruction,
      sourceUtterance: sourceUtterance ?? task.spec.sourceUtterance,
    };
    this.transition(task, 'queued', 'planning', 'updated task scope', instruction);
    return cloneTask(task);
  }

  /** Atomically claim a queued task for execution. */
  claimQueued(id: string, summary = 'starting background worker'): TaskSnapshot | null {
    const task = this.tasks.get(id);
    if (!task || task.state !== 'queued') return null;
    this.transition(task, 'running', 'planning', summary);
    return toSnapshot(task);
  }

  /** Mark a task as running at a material phase. */
  markRunning(
    id: string,
    phase: BackgroundWorkerTaskPhase,
    summary: string,
    detail?: string,
    meta?: TaskEventMeta,
  ): void {
    const task = this.tasks.get(id);
    if (!task) return;
    this.transition(task, 'running', phase, summary, detail, meta);
  }

  /** Block a task on concrete missing input or external state. */
  block(id: string, summary: string, detail?: string, meta?: TaskEventMeta): void {
    const task = this.tasks.get(id);
    if (!task) return;
    this.transition(task, 'blocked', 'blocked', summary, detail, meta);
  }

  /** Park a task on an approval prompt. */
  waitForPermission(id: string, summary: string, detail?: string, meta?: TaskEventMeta): void {
    const task = this.tasks.get(id);
    if (!task) return;
    this.transition(task, 'waiting_for_permission', 'permission', summary, detail, meta);
  }

  /** Finish a task successfully. */
  complete(id: string, summary: string, detail?: string, meta?: TaskEventMeta): void {
    const task = this.tasks.get(id);
    if (!task) return;
    this.transition(task, 'completed', 'done', summary, detail, meta);
  }

  /** Finish a task unsuccessfully. */
  fail(id: string, summary: string, detail?: string, meta?: TaskEventMeta): void {
    const task = this.tasks.get(id);
    if (!task) return;
    this.transition(task, 'failed', 'done', summary, detail, meta);
  }

  /** Cancel a task while keeping it visible in history. */
  cancel(id: string, summary = 'cancelled by user', meta?: TaskEventMeta): void {
    const task = this.tasks.get(id);
    if (!task) return;
    this.transition(task, 'cancelled', 'done', summary, undefined, meta);
  }

  /** Remove all task state, used by session reset. */
  reset(): void {
    this.tasks.clear();
    this.nextId = 1;
    this.publish();
  }

  /** Find the newest non-terminal task. */
  latestActive(): TaskSnapshot | null {
    const active = this.snapshot().filter((task) => !isTerminalTaskState(task.state));
    return active.at(-1) ?? null;
  }

  private transition(
    task: BackgroundWorkerTask,
    state: BackgroundWorkerTaskState,
    phase: BackgroundWorkerTaskPhase,
    summary: string,
    detail?: string,
    meta?: TaskEventMeta,
  ): void {
    task.state = state;
    task.phase = phase;
    task.summary = summary;
    task.detail = detail;
    task.updatedAt = Date.now();
    const event = eventFor(task, summary, detail, meta);
    task.events.push(event);
    this.publish();
    this.publishEvent(event, task);
  }

  private publish(): void {
    const snapshot = this.snapshot();
    for (const cb of this.subscribers) cb(snapshot);
  }

  private publishEvent(event: BackgroundWorkerTaskEvent, task: BackgroundWorkerTask): void {
    const snapshot = toSnapshot(task);
    for (const cb of this.eventSubscribers) cb({ ...event }, snapshot);
  }
}

/** Optional metadata attached to one task lifecycle event. */
export type TaskEventMeta = Pick<
  BackgroundWorkerTaskEvent,
  'source' | 'toolName' | 'toolCallId' | 'verification' | 'risk'
>;

/** True when no worker should spend more time on this task. */
export function isTerminalTaskState(state: BackgroundWorkerTaskState): boolean {
  return state === 'completed' || state === 'cancelled' || state === 'failed';
}

function toSnapshot(task: BackgroundWorkerTask): TaskSnapshot {
  return {
    id: task.spec.id,
    title: task.spec.title,
    instruction: task.spec.instruction,
    model: task.spec.model,
    workerRole: task.spec.workerRole,
    modelAssignment: task.spec.modelAssignment,
    toolPolicy: task.spec.toolPolicy,
    state: task.state,
    phase: task.phase,
    summary: task.summary,
    detail: task.detail,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    recentEvents: task.events.slice(-MAX_RECENT_EVENTS).map((event) => ({ ...event })),
  };
}

function cloneTask(task: BackgroundWorkerTask): BackgroundWorkerTask {
  return {
    ...task,
    spec: { ...task.spec },
    events: task.events.map((event) => ({ ...event })),
  };
}

function eventFor(
  task: BackgroundWorkerTask,
  summary: string,
  detail?: string,
  meta: TaskEventMeta = {},
): BackgroundWorkerTaskEvent {
  return {
    taskId: task.spec.id,
    state: task.state,
    phase: task.phase,
    summary,
    ts: Date.now(),
    detail,
    ...meta,
  };
}
