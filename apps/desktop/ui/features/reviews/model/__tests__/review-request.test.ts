import { describe, expect, test } from 'vitest';

import { reviewPrompt } from '../review-request.js';

describe('reviewPrompt', () => {
  test('keeps the requested worktree instruction and invokes the local skill', () => {
    expect(reviewPrompt({ scope: 'worktree' })).toBe(
      'Check this work tree and the changes, the good status of this work tree. You may inspect .exec/ planning documents to understand what has been built, focusing review findings on repository codebase changes.\n\nUse your review skill.',
    );
  });

  test('carries plan-comment context into the isolated review chat', () => {
    expect(reviewPrompt({ scope: 'plan-comment', context: 'Thread: tighten rollback criteria.' })).toContain(
      'Review this plan comment thread.\n\nThread: tighten rollback criteria.',
    );
  });
});
