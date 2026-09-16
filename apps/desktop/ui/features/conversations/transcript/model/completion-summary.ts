import type { ChangeEntry } from '../../../../entities/workspace/model/files.js';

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

export interface WorktreeCompletionSummary {
  conversationId: string;
  worktreePath: string;
  turnId: string;
  summary: WorkspaceChangeSummary | null;
}

interface CompletionTurn {
  id: string;
  ordinal: number;
  terminalState: 'completed' | 'interrupted' | 'failed' | 'cancelled' | null;
}

/** Selects the latest durable completion that can anchor a worktree summary. */
export function latestCompletedTurnId(turns: readonly CompletionTurn[]): string | null {
  let latest: CompletionTurn | null = null;
  for (const turn of turns) {
    if (turn.terminalState !== 'completed') continue;
    if (!latest || turn.ordinal > latest.ordinal) latest = turn;
  }
  return latest?.id ?? null;
}

/** Summarizes the live Git payload without reordering or mutating it. */
export function summarizeWorkspaceChanges(changes: readonly ChangeEntry[]): WorkspaceChangeSummary {
  let additions = 0;
  let removals = 0;
  let updatedFiles = 0;
  let addedFiles = 0;
  let removedFiles = 0;
  for (const change of changes) {
    additions += Math.max(0, change.additions);
    removals += Math.max(0, change.deletions);
    if (change.status === 'D') removedFiles += 1;
    else if (change.status === 'A' || change.status === 'U') addedFiles += 1;
    else updatedFiles += 1;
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
