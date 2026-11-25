import type { ReplicaMediaPorts } from "../model/media-contracts.js";
import { fullKey } from "../model/media-key.js";
import {
  ACTIVE_IMAGES_MAX,
  ADMISSION_DEADLINE_MS,
  ASSEMBLY_MAX_BYTES,
  FAILURE_RETRY_MS,
  INTAKE_MAX,
  QUEUE_MAX,
  sameRecord,
} from "../model/media-policy.js";
import type { FailureEntry, Intake } from "./media-ensure.js";
import { downloadMediaImage } from "./media-fetch.js";

/** What the queue needs of one attachment. */
export interface QueueState {
  readonly id: string;
  readonly ports: ReplicaMediaPorts;
  live: boolean;
  readonly controllers: Set<AbortController>;
  readonly tasks: Set<Promise<void>>;
}

export interface Task extends Intake {
  readonly state: QueueState;
}

export interface QueueDeps {
  readonly fetch?: typeof fetch;
  fenced(state: QueueState): boolean;
  /** Synchronous install of verified bytes; false when the cache refuses them. */
  install(task: Task, buffer: Uint8Array): boolean;
  failure(key: string): FailureEntry | undefined;
  forget(key: string): void;
  remember(state: QueueState, key: string): void;
}

/**
 * The single shared intake, FIFO queue and active set. Every limit is enforced at admission; the
 * one 30 second deadline is captured at intake, consumed by queue wait, and shared by every range
 * of the image. Reservations and counters release only after the physical work settles.
 */
export function createMediaQueue(deps: QueueDeps) {
  const intakes = new Map<string, Task>();
  const queue: Task[] = [];
  const waiters: Array<() => void> = [];
  let reservedBytes = 0;
  let active = 0;

  const wake = (): void => {
    for (const resume of waiters.splice(0)) resume();
  };

  const finish = (task: Task, ok: boolean): void => {
    intakes.delete(task.key);
    task.settle(ok);
    wake();
  };

  const run = async (task: Task, controller: AbortController, timer: ReturnType<typeof setTimeout>): Promise<void> => {
    const { state, record, hash } = task;
    const buffer = new Uint8Array(record.bytes);
    const current = () =>
      !deps.fenced(state) && state.ports.epochs().open === task.open && sameRecord(state.ports.media(hash), record);
    let ok = false;
    try {
      await downloadMediaImage({
        projectId: state.ports.projectId,
        record,
        signal: controller.signal,
        buffer,
        current,
        fetch: deps.fetch,
      });
      // Synchronous from the hash to the install: nothing can interleave.
      ok = current() && deps.install(task, buffer);
    } catch {
      // Demand failures settle false and enter the bounded failure cache below;
      // a later frame may retry after its window. ensure() maps false to fixed
      // error copy. Raw fetch/cache errors do not escape a retired replica.
    }
    // Release only now, after the physical fetch and body promises settled.
    clearTimeout(timer);
    state.controllers.delete(controller);
    reservedBytes -= record.bytes;
    active -= 1;
    if (!ok && current()) deps.remember(state, task.key);
    finish(task, ok);
    pump();
  };

  const start = (task: Task): void => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(0, task.deadlineAt - performance.now()));
    active += 1;
    reservedBytes += task.record.bytes;
    task.state.controllers.add(controller);
    const promise = run(task, controller, timer);
    task.state.tasks.add(promise);
    void promise.finally(() => task.state.tasks.delete(promise));
  };

  /** Queue wait consumes the one intake deadline; activation never resets it. */
  function pump(): void {
    while (active < ACTIVE_IMAGES_MAX) {
      const task = queue[0];
      if (!task) return;
      const expired = performance.now() >= task.deadlineAt;
      if (!task.state.live || expired) {
        queue.shift();
        if (expired && !deps.fenced(task.state)) deps.remember(task.state, task.key);
        finish(task, false);
        continue;
      }
      if (reservedBytes + task.record.bytes > ASSEMBLY_MAX_BYTES) return;
      queue.shift();
      start(task);
    }
  }

  return {
    admit(state: QueueState, hash: string, force: boolean): Task | null {
      const record = state.ports.media(hash);
      // Image hydration NEVER fetches audio or video bytes (R5, R18).
      if (!record || record.kind !== "image") return null;
      const epochs = state.ports.epochs();
      const key = fullKey(epochs, state.ports.projectId, record);
      const known = intakes.get(key);
      if (known) return known.state === state ? known : null;
      const failure = deps.failure(key);
      if (failure) {
        if (!force && performance.now() - failure.failedAt < FAILURE_RETRY_MS) return null;
        deps.forget(key);
      }
      if (intakes.size >= INTAKE_MAX || queue.length >= QUEUE_MAX) return null;
      let settle: (ok: boolean) => void = () => undefined;
      const done = new Promise<boolean>((resolve) => {
        settle = resolve;
      });
      const task: Task = {
        key,
        hash,
        record,
        deadlineAt: performance.now() + ADMISSION_DEADLINE_MS,
        open: epochs.open,
        done,
        settle,
        state,
      };
      intakes.set(key, task);
      queue.push(task);
      pump();
      return task;
    },
    /** Removes this attachment's queued (not started) keys synchronously. */
    dropQueued(state: QueueState): void {
      for (let index = queue.length - 1; index >= 0; index -= 1) {
        const queued = queue[index];
        if (queued?.state !== state) continue;
        queue.splice(index, 1);
        finish(queued, false);
      }
    },
    wait(signal?: AbortSignal): Promise<void> {
      return new Promise((resolve) => {
        const resume = () => {
          const index = waiters.indexOf(resume);
          if (index >= 0) waiters.splice(index, 1);
          signal?.removeEventListener("abort", resume);
          resolve();
        };
        waiters.push(resume);
        signal?.addEventListener("abort", resume, { once: true });
      });
    },
  };
}
