import type { StopPreview } from './contracts.js';

export interface StopConfirmationCopy {
  title: string;
  paragraphs: readonly string[];
  actionLabel: string;
  pendingActionLabel: string;
}

/**
 * Copy for a daemon-owned stop preview.
 *
 * The renderer intentionally receives only the already-calculated preview.
 * It never infers branch membership or a target count from its local tree.
 */
export function stopConfirmationCopy(
  preview: StopPreview,
  targetTitle: string,
): StopConfirmationCopy {
  switch (preview.targetKind) {
    case 'leaf_worker':
      return {
        title: 'Stop worker?',
        paragraphs: [
          `${targetTitle} will stop.`,
          'Its parent orchestrator will be notified.',
          'Any partial changes will be kept for review.',
        ],
        actionLabel: 'Stop worker',
        pendingActionLabel: 'Stopping...',
      };
    case 'sub_orchestrator':
      return branchCopy(preview, targetTitle);
    case 'root_orchestrator':
      return rootCopy(preview);
  }
}

function branchCopy(preview: StopPreview, targetTitle: string): StopConfirmationCopy {
  const descendants = preview.activeDescendantCount;
  const workerWord = descendants === 1 ? 'worker' : 'workers';
  const branchSentence = descendants === 0
    ? `${targetTitle} has no active workers.`
    : `${targetTitle} coordinates ${descendants} active ${workerWord}.`;
  return {
    title: 'Stop this work branch?',
    paragraphs: [
      branchSentence,
      descendants === 0
        ? 'Stopping it will stop the coordinator only.'
        : 'Stopping it will stop those workers too.',
      'The root orchestrator will be notified.',
      'Any partial changes will be kept for review.',
    ],
    actionLabel: `Stop ${agentCountLabel(preview.activeTargetCount)}`,
    pendingActionLabel: `Stopping ${agentCountLabel(preview.activeTargetCount)}...`,
  };
}

function rootCopy(preview: StopPreview): StopConfirmationCopy {
  const descendants = Math.max(0, preview.activeTargetCount - 1);
  const workerWord = descendants === 1 ? 'worker' : 'workers';
  return {
    title: 'Stop this coordinated work?',
    paragraphs: [
      `This will stop the root orchestrator and ${descendants} active ${workerWord}.`,
      'Any partial changes will be kept for review.',
      'The work will not restart automatically.',
    ],
    actionLabel: 'Stop all work',
    pendingActionLabel: 'Stopping...',
  };
}

function agentCountLabel(count: number): string {
  return `${count} ${count === 1 ? 'agent' : 'agents'}`;
}
