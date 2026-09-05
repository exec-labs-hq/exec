import type { ChangeEntry } from './workspace-model.js';

export interface WorkspaceChangeSummary {
  filesChanged: number;
  additions: number;
  removals: number;
  changedLines: number;
  updatedFiles: number;
  addedFiles: number;
  removedFiles: number;
  preview: ChangeEntry[];
}

interface CompletionTurn {
  id: string;
  ordinal: number;
  terminalState: 'completed' | 'interrupted' | 'failed' | 'cancelled' | null;
}

/**
 * Selects the one completed turn that anchors the current worktree summary.
 * Conversation turns are durable, while Git status is intentionally read live
 * so the card always represents the complete worktree, not a past session.
 */
export function latestCompletedTurnId(turns: readonly CompletionTurn[]): string | null {
  let latest: CompletionTurn | null = null;

  for (const turn of turns) {
    if (turn.terminalState !== 'completed') continue;
    if (!latest || turn.ordinal > latest.ordinal) latest = turn;
  }

  return latest?.id ?? null;
}

/**
 * Converts the Git status payload into the small, stable summary shown when a
 * task finishes. The function deliberately never mutates the shared Git list:
 * the right panel owns that list and may be refreshing at the same time.
 */
export function summarizeWorkspaceChanges(changes: readonly ChangeEntry[]): WorkspaceChangeSummary {
  let additions = 0;
  let removals = 0;
  let updatedFiles = 0;
  let addedFiles = 0;
  let removedFiles = 0;

  for (const change of changes) {
    additions += Math.max(0, change.additions);
    removals += Math.max(0, change.deletions);
    if (change.status === 'D') {
      removedFiles += 1;
    } else if (change.status === 'A' || change.status === 'U') {
      addedFiles += 1;
    } else {
      updatedFiles += 1;
    }
  }

  const preview = [...changes]
    .sort((left, right) => {
      const lineDifference = (right.additions + right.deletions) - (left.additions + left.deletions);
      if (lineDifference !== 0) return lineDifference;
      return left.path < right.path ? -1 : left.path > right.path ? 1 : 0;
    })
    .slice(0, 3);

  return {
    filesChanged: changes.length,
    additions,
    removals,
    changedLines: additions + removals,
    updatedFiles,
    addedFiles,
    removedFiles,
    preview,
  };
}
