/**
 * The delegation backend for the desktop app: the work happens in a conversation the desktop owns.
 *
 * Why: the voice host has no agent. A request is handed to the desktop, which sends it to the
 * person's coding conversation and reports back; this class turns those reports into the
 * `BackendEvent`s `LiveCall` expects. A task the desktop never answers ends on a deadline, so the
 * person is told instead of left waiting.
 */

import type { BackendEvent, BackendTask, DelegationBackend } from './LiveCall.js';

/**
 * A task that has reported nothing for this long is reported as failed. It is silence, not age: each
 * report from the desktop restarts it, because a coding agent may work for an hour. It is longer than
 * the desktop's own silence limit, so the desktop is the one that reports a stalled agent first.
 */
export const DEFAULT_TASK_TIMEOUT_MS = 25 * 60_000;

class Channel {
  private readonly items: BackendEvent[] = [];
  private waiter: (() => void) | null = null;
  private closed = false;

  push(event: BackendEvent): void {
    if (this.closed) return;
    this.items.push(event);
    this.wake();
  }

  close(): void {
    this.closed = true;
    this.wake();
  }

  async *events(): AsyncGenerator<BackendEvent> {
    while (true) {
      const next = this.items.shift();
      if (next) {
        yield next;
        continue;
      }
      if (this.closed) return;
      await new Promise<void>((resolve) => { this.waiter = resolve; });
    }
  }

  private wake(): void {
    const waiter = this.waiter;
    this.waiter = null;
    waiter?.();
  }
}

export class RemoteBackend implements DelegationBackend {
  private readonly channels = new Map<string, Channel>();
  private readonly restarts = new Map<string, () => void>();

  constructor(
    private readonly sendRequest: (task: BackendTask) => void,
    private readonly taskTimeoutMs: number = DEFAULT_TASK_TIMEOUT_MS,
  ) {}

  async *run(task: BackendTask, signal: AbortSignal): AsyncGenerator<BackendEvent> {
    const channel = new Channel();
    this.channels.set(task.id, channel);
    const stop = (): void => channel.close();
    signal.addEventListener('abort', stop, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const restart = (): void => {
      clearTimeout(timer);
      timer = setTimeout(
        () => channel.push({ type: 'failed', message: 'That took too long, so I stopped waiting.' }),
        this.taskTimeoutMs,
      );
    };
    restart();
    this.restarts.set(task.id, restart);
    try {
      this.sendRequest(task);
      for await (const event of channel.events()) {
        yield event;
        if (event.type === 'done' || event.type === 'failed') return;
      }
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      this.channels.delete(task.id);
      this.restarts.delete(task.id);
    }
  }

  /** A report from the desktop. False when the task is unknown or already finished. */
  update(taskId: string, event: BackendEvent): boolean {
    const channel = this.channels.get(taskId);
    if (!channel) return false;
    this.restarts.get(taskId)?.();
    channel.push(event);
    return true;
  }
}
