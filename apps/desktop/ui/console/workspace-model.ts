/**
 * Persisted Repository → Thread workspace vocabulary shared by the console and the
 * typed Tauri wrappers. Rust/SQLite is the real source of truth; sample rows
 * exist only in the browser design harness.
 */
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

/**
 * Choose the repository thread that should host a plan. Prefer the currently
 * active thread when it belongs to the repository, otherwise the most recently
 * active thread in that repository. Returns null when the repository has no
 * thread yet, in which case the caller must create a worktree.
 *
 * Pure: `threads` is never mutated (only a filtered copy is sorted).
 */
export function latestRepositoryThread(
  threads: Thread[],
  repositoryId: string,
  activeThreadId: string | null,
): Thread | null {
  const active = threads.find((candidate) => candidate.id === activeThreadId) ?? null;
  if (active && active.repositoryId === repositoryId) return active;
  return (
    threads
      .filter((candidate) => candidate.repositoryId === repositoryId)
      .sort((left, right) => right.lastActive - left.lastActive)[0] ?? null
  );
}

export interface FileNode {
  name: string;
  /** Absolute machine path returned by Rust. Never construct this in the UI. */
  path: string;
  kind: 'folder' | 'file';
  badge?: string;
  /** Browser-harness preview only; native file content comes from `read_file`. */
  content?: string;
}

export interface ChangeEntry {
  path: string;
  /** Source path in the comparison tree for a rename. */
  previousPath?: string;
  status: 'M' | 'A' | 'D' | 'U' | 'R';
  additions: number;
  deletions: number;
}

export interface FileContents {
  content: string;
  language: string;
  readOnly?: boolean;
}

export interface FileMetadata {
  path: string;
  name: string;
  size: number;
  modifiedAt: number;
  language: string;
  contentKind: 'text' | 'binary';
  mode: 'editable' | 'large-readonly' | 'metadata-only' | 'binary';
}

export interface FileChunk {
  offset: number;
  nextOffset: number;
  content: string;
  eof: boolean;
}

export interface FileSearchPage {
  matches: Array<{ offset: number; preview: string }>;
  nextCursor?: number;
}

export interface TaskArtifact {
  id: string;
  title: string;
  status: 'todo' | 'doing' | 'done';
}

export interface CodeArtifact {
  id: string;
  path: string;
  language: string;
  excerpt: string;
}

export interface ThreadArtifacts {
  tasks: TaskArtifact[];
  code: CodeArtifact[];
}

export function emptyArtifacts(): ThreadArtifacts {
  return { tasks: [], code: [] };
}

export function emptyWorkspace(): Workspace {
  return { version: 1, repositories: [], threads: [] };
}

const now = Date.now();
const MIN = 60_000;

/** Browser-only fixture. Native builds immediately replace it from SQLite. */
export const SAMPLE_WORKSPACE: Workspace = {
  version: 1,
  repositories: [
    {
      id: 'p-tune',
      name: 'tune-rpa',
      path: '/mock/tune-rpa',
      baseBranch: 'main',
      origin: 'local',
      color: 'var(--color-act)',
      createdAt: now - 300 * MIN,
      updatedAt: now - 3 * MIN,
    },
    {
      id: "p-exec",
      name: "exec",
      path: "/mock/exec",
      baseBranch: 'main',
      origin: 'github',
      remoteUrl: "https://github.com/example/exec.git",
      color: 'var(--color-agent)',
      createdAt: now - 600 * MIN,
      updatedAt: now - 40 * MIN,
    },
  ],
  threads: [
    {
      id: 't-ide',
      repositoryId: "p-exec",
      title: 'Voice-based IDE user flow',
      branch: "WT-T1DE0",
      worktreePath: "/mock/.exec-threads/p-exec/t-ide",
      state: 'active',
      archiveCommit: null,
      archivedAt: null,
      lastActive: now - 3 * MIN,
      pinned: true,
      createdAt: now - 100 * MIN,
      updatedAt: now - 3 * MIN,
    },
    {
      id: 't-intro',
      repositoryId: 'p-tune',
      title: 'Professional self-introduction',
      branch: "WT-1NTR0",
      worktreePath: "/mock/.exec-threads/p-tune/t-intro",
      state: 'active',
      archiveCommit: null,
      archivedAt: null,
      lastActive: now - 40 * MIN,
      pinned: false,
      createdAt: now - 80 * MIN,
      updatedAt: now - 40 * MIN,
    },
  ],
};

export const SAMPLE_FILES: FileNode[] = [
  { name: 'app', path: '/mock/exec/app', kind: 'folder' },
  { name: 'components', path: '/mock/exec/components', kind: 'folder' },
  { name: '.gitignore', path: '/mock/exec/.gitignore', kind: 'file', badge: 'git' },
  {
    name: 'constants.ts',
    path: '/mock/exec/constants.ts',
    kind: 'file',
    badge: 'ts',
    content: "export const APP_NAME = 'Exec';\nexport const DEFAULT_BRANCH = 'main';",
  },
  { name: 'package.json', path: '/mock/exec/package.json', kind: 'file', badge: 'json' },
];

export const SAMPLE_ARTIFACTS: ThreadArtifacts = {
  tasks: [
    { id: 'k1', title: 'Unify repositories and tasks in the rail', status: 'done' },
    { id: 'k2', title: 'Dock the voice pill into the IDE on focus', status: 'doing' },
  ],
  code: [],
};

export function isBrowserWorkspaceHarness(): boolean {
  return import.meta.env.DEV && !('__TAURI_INTERNALS__' in window);
}

function forceEmpty(): boolean {
  return isBrowserWorkspaceHarness() && new URLSearchParams(window.location.search).has('empty');
}

export function getInitialWorkspace(): Workspace {
  return isBrowserWorkspaceHarness() && !forceEmpty() ? SAMPLE_WORKSPACE : emptyWorkspace();
}

export function getSampleFiles(): FileNode[] {
  return isBrowserWorkspaceHarness() && !forceEmpty() ? SAMPLE_FILES : [];
}

export function getInitialArtifacts(): ThreadArtifacts {
  return isBrowserWorkspaceHarness() && !forceEmpty() ? SAMPLE_ARTIFACTS : emptyArtifacts();
}
