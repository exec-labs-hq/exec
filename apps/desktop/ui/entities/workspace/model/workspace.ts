/** Persisted repository and worktree data returned by the native workspace client. */
export interface Repository {
  id: string;
  name: string;
  /** Machine-local repository root, for example `/Users/me/code/exec`. */
  path: string;
  baseBranch: string;
  origin: 'local' | 'github' | 'scaffold';
  remoteUrl?: string | null;
  color?: string | null;
  avatarUrl?: string | null;
  createdAt: number;
  updatedAt: number;
}

/** One durable worktree. Chat tabs are conversations inside this thread. */
export interface Thread {
  id: string;
  repositoryId: string;
  title: string;
  branch: string;
  worktreePath: string;
  state: 'active' | 'archiving' | 'archived';
  archiveCommit?: string | null;
  archivedAt?: number | null;
  lastActive: number;
  pinned: boolean;
  createdAt: number;
  updatedAt: number;
  /** Native-owned Loop provenance and latest Run belonging to this worktree. */
  loopId?: string | null;
  loopName?: string | null;
  loopRunId?: string | null;
  loopRunPhase?: 'queued' | 'preparing' | 'running' | 'needs_human' | 'settled' | null;
  loopNeedsHuman?: boolean;
  /** Set by the core queue event when all ten turn slots are occupied. */
  queued?: boolean;
  /** A background chat finished since this thread was last viewed. */
  activity?: boolean;
}

export interface Workspace {
  version: number;
  repositories: Repository[];
  threads: Thread[];
}
