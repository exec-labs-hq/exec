import type { ThreadArtifacts } from '../../../entities/workspace/model/artifacts.js';
import type { FileNode } from '../../../entities/workspace/model/files.js';
import type { Workspace } from '../../../entities/workspace/model/workspace.js';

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
      id: 'p-exec',
      name: 'exec',
      path: '/mock/exec',
      baseBranch: 'main',
      origin: 'github',
      remoteUrl: 'https://github.com/example/exec.git',
      color: 'var(--color-agent)',
      createdAt: now - 600 * MIN,
      updatedAt: now - 40 * MIN,
    },
  ],
  threads: [
    {
      id: 't-ide',
      repositoryId: 'p-exec',
      title: 'Voice-based IDE user flow',
      branch: 'WT-T1DE0',
      worktreePath: '/mock/.exec-threads/p-exec/t-ide',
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
      branch: 'WT-1NTR0',
      worktreePath: '/mock/.exec-threads/p-tune/t-intro',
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
