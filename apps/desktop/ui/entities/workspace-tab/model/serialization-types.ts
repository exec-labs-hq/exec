import type { TerminalLaunch, TerminalWorkerOutcome } from './types.js';
import type { WorkspaceTab } from './state.js';

export interface SerializedWorkspaceTab {
  id: string;
  kind: WorkspaceTab['kind'];
  title: string;
  pinned?: boolean;
  unpinnedIndex?: number;
  projectId?: string;
  artifactId?: string;
  slug?: string;
  pageId?: string | null;
  versionId?: string | null;
  draft?: boolean;
  surface?: 'editor';
  sessionId?: string | null;
  threadId?: string | null;
  harnessId?: string | null;
  selectedModelId?: string | null;
  planning?: boolean;
  path?: string;
  language?: string;
  readOnly?: boolean;
  relPath?: string;
  worktreePath?: string;
  mode?: 'diff' | 'edit';
  slotId?: string;
  cwd?: string;
  launch?: TerminalLaunch;
  pausedByArchive?: true;
  workerOutcome?: TerminalWorkerOutcome;
  delegation?: {
    workerId: string;
    roleName: string;
  };
}

export interface SerializedWorkspaceTabsState {
  version: 1;
  activeId: string;
  tabs: SerializedWorkspaceTab[];
}
