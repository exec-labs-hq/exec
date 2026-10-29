/** What the sidebar knows about the sessions of one workspace. */
export type SessionStatus =
  | 'needs_you'
  | 'failed'
  | 'working'
  | 'waiting'
  | 'starting'
  | 'queued'
  | 'idle'
  | 'done'
  | 'stopped';

export interface SessionCounts {
  needsYou: number;
  working: number;
  /** Queued requests and agents waiting on their children. */
  waiting: number;
  /** Failures the person has not opened yet. */
  failedUnseen: number;
  paused: number;
  idle: number;
  total: number;
}

export interface SessionRow {
  /** A chat's conversation id, a worker id, or a queued request id. */
  id: string;
  conversationId: string | null;
  terminalSlotId: string | null;
  harnessId: string;
  title: string;
  roleLabel: string;
  isolation: 'shared' | 'worktree';
  statusState: SessionStatus;
  statusLabel: string;
  updatedAtMs?: number;
}

export interface ThreadSessions {
  counts: SessionCounts;
  /** The most pressing first: eight by default, more when the caller asks. */
  sessions: SessionRow[];
  /** Agents working right now across every workspace. */
  activeParallelCount: number;
}

export const EMPTY_SESSIONS: ThreadSessions = {
  counts: { needsYou: 0, working: 0, waiting: 0, failedUnseen: 0, paused: 0, idle: 0, total: 0 },
  sessions: [],
  activeParallelCount: 0,
};

/** The daemon omits counts it has no source for, so a missing one is zero. */
export function decodeThreadSessions(value: unknown): ThreadSessions {
  if (typeof value !== 'object' || value === null) return EMPTY_SESSIONS;
  const raw = value as Partial<ThreadSessions>;
  return {
    counts: { ...EMPTY_SESSIONS.counts, ...raw.counts },
    sessions: Array.isArray(raw.sessions) ? raw.sessions : [],
    activeParallelCount: typeof raw.activeParallelCount === 'number' ? raw.activeParallelCount : 0,
  };
}
