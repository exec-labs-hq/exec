import type { LoopRun } from './loop-run.js';

/** Native-owned association and latest Run for this worktree, never inferred from its name. */
export interface LoopWorkspaceMetadata {
  state: 'active' | 'archiving' | 'archived';
  loopId?: string | null;
  loopName?: string | null;
  loopRunId?: string | null;
  loopRunPhase?: LoopRun['phase'] | null;
  loopNeedsHuman?: boolean;
}

export interface LoopWorkspacePresentation {
  label: string;
  needsHuman: boolean;
  pausedRun: {loopId: string; runId: string} | null;
}

export function loopWorkspacePresentation(thread: LoopWorkspaceMetadata): LoopWorkspacePresentation | null {
  if (thread.state !== 'active' || !thread.loopId?.trim()) return null;
  const name = thread.loopName?.trim();
  const needsHuman = thread.loopNeedsHuman === true || thread.loopRunPhase === 'needs_human';
  return {
    label: name ? `From Loop: ${name}` : 'From Loop',
    needsHuman,
    pausedRun: needsHuman && thread.loopRunId?.trim() ? {loopId: thread.loopId, runId: thread.loopRunId} : null,
  };
}
