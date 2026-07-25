/**
 * Persisted Project → Thread workspace vocabulary shared by the hub and the
 * typed Tauri wrappers. Rust/SQLite is the real source of truth; sample rows
 * exist only in the browser design harness.
 */
export interface Project {
  id: string;
  name: string;
  /** Machine-local repository root, for example `/Users/me/code/vox`. */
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
  projectId: string;
  title: string;
  branch: string;
  worktreePath: string;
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
  projects: Project[];
  threads: Thread[];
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
  return { version: 1, projects: [], threads: [] };
}

const now = Date.now();
const MIN = 60_000;

/** Browser-only fixture. Native builds immediately replace it from SQLite. */
export const SAMPLE_WORKSPACE: Workspace = {
  version: 1,
  projects: [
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
      id: 'p-vox',
      name: 'vox',
      path: '/mock/vox',
      baseBranch: 'main',
      origin: 'github',
      remoteUrl: 'https://github.com/example/vox.git',
      color: 'var(--color-agent)',
      createdAt: now - 600 * MIN,
      updatedAt: now - 40 * MIN,
    },
  ],
  threads: [
    {
      id: 't-ide',
      projectId: 'p-vox',
      title: 'Voice-based IDE user flow',
      branch: 'vox/thread/t-ide',
      worktreePath: '/mock/.vox-threads/p-vox/t-ide',
      lastActive: now - 3 * MIN,
      pinned: true,
      createdAt: now - 100 * MIN,
      updatedAt: now - 3 * MIN,
    },
    {
      id: 't-intro',
      projectId: 'p-tune',
      title: 'Professional self-introduction',
      branch: 'vox/thread/t-intro',
      worktreePath: '/mock/.vox-threads/p-tune/t-intro',
      lastActive: now - 40 * MIN,
      pinned: false,
      createdAt: now - 80 * MIN,
      updatedAt: now - 40 * MIN,
    },
  ],
};

export const SAMPLE_FILES: FileNode[] = [
  { name: 'app', path: '/mock/vox/app', kind: 'folder' },
  { name: 'components', path: '/mock/vox/components', kind: 'folder' },
  { name: '.gitignore', path: '/mock/vox/.gitignore', kind: 'file', badge: 'git' },
  {
    name: 'constants.ts',
    path: '/mock/vox/constants.ts',
    kind: 'file',
    badge: 'ts',
    content: "export const APP_NAME = 'Vox';\nexport const DEFAULT_BRANCH = 'main';",
  },
  { name: 'package.json', path: '/mock/vox/package.json', kind: 'file', badge: 'json' },
];

export const SAMPLE_ARTIFACTS: ThreadArtifacts = {
  tasks: [
    { id: 'k1', title: 'Wire the Work/Code workspace switcher', status: 'done' },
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
