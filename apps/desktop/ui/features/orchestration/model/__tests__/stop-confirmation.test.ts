import { describe, expect, it } from 'vitest';

import type { StopPreview } from '../contracts.js';
import { stopConfirmationCopy } from '../stop-confirmation.js';

function preview(targetKind: StopPreview['targetKind'], activeTargetCount: number, activeDescendantCount: number): StopPreview {
  return {
    runId: 'run-1',
    workerId: 'worker-1',
    targetKind,
    scope: targetKind === 'leaf_worker' ? 'worker' : targetKind === 'root_orchestrator' ? 'run' : 'branch',
    activeTargetCount,
    activeDescendantCount,
    mayHavePartialChanges: true,
    treeVersion: 'tree-v1',
  };
}

describe('stopConfirmationCopy', () => {
  it('uses worker-specific copy without inferring a wider scope', () => {
    expect(stopConfirmationCopy(preview('leaf_worker', 1, 0), 'Research worker')).toEqual({
      title: 'Stop worker?',
      paragraphs: [
        'Research worker will stop.',
        'Its parent orchestrator will be notified.',
        'Any partial changes will be kept for review.',
      ],
      actionLabel: 'Stop worker',
      pendingActionLabel: 'Stopping...',
    });
  });

  it('uses branch-specific copy from the daemon-provided descendant count', () => {
    expect(stopConfirmationCopy(preview('sub_orchestrator', 3, 2), 'Implementation branch')).toEqual({
      title: 'Stop this work branch?',
      paragraphs: [
        'Implementation branch coordinates 2 active workers.',
        'Stopping it will stop those workers too.',
        'The root orchestrator will be notified.',
        'Any partial changes will be kept for review.',
      ],
      actionLabel: 'Stop 3 agents',
      pendingActionLabel: 'Stopping 3 agents...',
    });
  });

  it('describes a root scope and the no-descendant branch edge case truthfully', () => {
    expect(stopConfirmationCopy(preview('root_orchestrator', 4, 3), 'ignored')).toEqual({
      title: 'Stop this coordinated work?',
      paragraphs: [
        'This will stop the root orchestrator and 3 active workers.',
        'Any partial changes will be kept for review.',
        'The work will not restart automatically.',
      ],
      actionLabel: 'Stop all work',
      pendingActionLabel: 'Stopping...',
    });
    expect(stopConfirmationCopy(preview('sub_orchestrator', 1, 0), 'Review branch').paragraphs).toContain(
      'Stopping it will stop the coordinator only.',
    );
  });
});
