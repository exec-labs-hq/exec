import assert from 'node:assert/strict';
import test from 'node:test';
import {
  gitFileAtBaseArgs,
  gitFileAtHeadArgs,
  gitReviewStatusArgs,
  gitStatusArgs,
} from '../ui/shared/ipc-contracts.js';
import { errorMessage } from '../ui/shared/operations.js';

test('Git IPC argument builders preserve the native snake_case contract', () => {
  assert.deepEqual(gitStatusArgs('/repo'), { worktree_path: '/repo' });
  assert.deepEqual(gitFileAtHeadArgs('/repo', 'package.json'), {
    worktree_path: '/repo',
    rel_path: 'package.json',
  });
  assert.deepEqual(gitReviewStatusArgs('/repo', 'main'), {
    worktree_path: '/repo',
    base_branch: 'main',
  });
  assert.deepEqual(gitFileAtBaseArgs('/repo', 'main', 'package.json'), {
    worktree_path: '/repo',
    base_branch: 'main',
    rel_path: 'package.json',
  });
});

test('structured native failures render their reviewed message', () => {
  assert.equal(
    errorMessage({ code: 'process_failed', message: 'The Git file could not be read.', retryable: true }),
    'The Git file could not be read.',
  );
  assert.equal(errorMessage({ unexpected: true }), 'The request could not be completed.');
});
