import type { SessionClient } from '../protocol/client.js';

export const MAX_PARALLEL_TURNS = 10;

export interface OpenSessionInput {
  sessionId: string;
  cwd: string;
  title?: string;
}

export interface RegistrySession extends SessionClient {
  start?(): Promise<void>;
  stop?(): Promise<void>;
}

interface QueuedTurn<T extends RegistrySession> {
  sessionId: string;
  session: T;
  text: string;
  resolve: () => void;
  reject: (error: unknown) => void;
}

/** Owns N independent sessions and schedules text turns. The global cap is
 * ten, while each individual session remains single-writer. Example: turns in
 * sessions A and B run together; a second A turn waits behind the first A. */
export class SessionRegistry<T extends RegistrySession> {
  private readonly sessions = new Map<string, T>();
  private focusedId: string | null = null;
  private readonly activeSessions = new Set<string>();
  private readonly queue: Array<QueuedTurn<T>> = [];

  constructor(
    private readonly factory: (input: OpenSessionInput) => T,
    private readonly maxParallelTurns = MAX_PARALLEL_TURNS,
    private readonly onQueueChange: (sessionId: string, queued: boolean) => void = () => {},
    private readonly onFocusChange: (session: T | null) => void = () => {},
    private readonly beforeFocusChange: (outgoing: T | null) => void = () => {},
  ) {
    if (!Number.isInteger(maxParallelTurns) || maxParallelTurns < 1) {
      throw new Error('maxParallelTurns must be at least 1');
    }
  }

  async open(input: OpenSessionInput): Promise<T> {
    const existing = this.sessions.get(input.sessionId);
    if (existing) return existing;
    const session = this.factory(input);
    this.sessions.set(input.sessionId, session);
    try {
      await session.start?.();
    } catch (error) {
      this.sessions.delete(input.sessionId);
      throw error;
    }
    return session;
  }

  async close(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    this.sessions.delete(sessionId);
    for (let index = this.queue.length - 1; index >= 0; index -= 1) {
      const item = this.queue[index];
      if (item?.sessionId !== sessionId) continue;
      this.queue.splice(index, 1);
      item.reject(new Error('session closed'));
    }
    this.onQueueChange(sessionId, false);
    if (this.focusedId === sessionId) {
      this.beforeFocusChange(session);
      this.focusedId = null;
      this.onFocusChange(null);
    }
    await session.stop?.();
  }

  focus(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`unknown session: ${sessionId}`);
    this.beforeFocusChange(this.focused());
    this.focusedId = sessionId;
    this.onFocusChange(session);
  }

  get(sessionId: string): T | null {
    return this.sessions.get(sessionId) ?? null;
  }

  focused(): T | null {
    return this.focusedId ? this.get(this.focusedId) : null;
  }

  all(): T[] {
    return [...this.sessions.values()];
  }

  runningCount(): number {
    return this.activeSessions.size;
  }

  enqueueTurn(session: T, text: string): Promise<void> {
    const sessionId = this.idFor(session);
    return new Promise<void>((resolve, reject) => {
      this.queue.push({ sessionId, session, text, resolve, reject });
      this.schedule();
      if (this.queue.some((item) => item.sessionId === sessionId)) {
        this.onQueueChange(sessionId, true);
      }
    });
  }

  async stopAll(): Promise<void> {
    await Promise.all(this.all().map((session) => this.close(this.idFor(session))));
  }

  private idFor(session: T): string {
    for (const [id, candidate] of this.sessions) if (candidate === session) return id;
    throw new Error('session is not registered');
  }

  private schedule(): void {
    while (this.activeSessions.size < this.maxParallelTurns) {
      const index = this.queue.findIndex((item) => !this.activeSessions.has(item.sessionId));
      if (index < 0) return;
      const [item] = this.queue.splice(index, 1);
      if (!item) return;
      this.activeSessions.add(item.sessionId);
      if (!this.queue.some((queued) => queued.sessionId === item.sessionId)) {
        this.onQueueChange(item.sessionId, false);
      }
      void item.session.handleLiveUtterance(item.text).then(item.resolve, item.reject).finally(() => {
        this.activeSessions.delete(item.sessionId);
        this.schedule();
      });
    }
  }
}
