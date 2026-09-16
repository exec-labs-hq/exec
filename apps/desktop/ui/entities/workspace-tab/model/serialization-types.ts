import type { TerminalLaunch } from './types.js';
import type { WorkspaceTab } from './state.js';

export interface SerializedWorkspaceTab {
  id: string;
  kind: WorkspaceTab['kind'];
  title: string;
  pinned?: boolean;
  unpinnedIndex?: number;
  sessionId?: string | null;
  threadId?: string | null;
  harnessId?: string | null;
  selectedModelId?: string | null;
  planId?: string;
  path?: string;
  language?: string;
  readOnly?: boolean;
  relPath?: string;
  worktreePath?: string;
  mode?: 'diff' | 'edit';
  slotId?: string;
  cwd?: string;
  launch?: TerminalLaunch;
}

export interface SerializedWorkspaceTabsState {
  version: 1;
  activeId: string;
  tabs: SerializedWorkspaceTab[];
}
