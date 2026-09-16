import type { ReactNode } from 'react';

import type { WorkspaceRailTab } from './model.js';

interface WorkspaceRailBranchesProps {
  tab: WorkspaceRailTab;
  plan: ReactNode;
  sessions: ReactNode;
  changes: ReactNode;
  files: ReactNode;
}

/** Selects exactly one destination while callers retain ownership of each branch's state and actions. */
export function WorkspaceRailBranches({ tab, plan, sessions, changes, files }: WorkspaceRailBranchesProps): ReactNode {
  if (tab === 'plan') return plan;
  if (tab === 'sessions') return sessions;
  if (tab === 'changes') return changes;
  return files;
}
