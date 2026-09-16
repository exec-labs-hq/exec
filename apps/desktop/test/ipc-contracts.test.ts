import assert from 'node:assert/strict';
import test from 'node:test';
import {
  gitFileAtBaseArgs,
  gitFileAtHeadArgs,
  gitReviewStatusArgs,
  gitStatusArgs,
} from '../ui/platform/tauri/git/contracts.js';
import { errorMessage } from '../ui/platform/tauri/operations.js';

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

test('structured native failures render generic fallback copy', () => {
  assert.equal(
    errorMessage({ code: 'process_failed', message: 'The Git file could not be read.', retryable: true }),
    "Couldn't complete that action. Try again.",
  );
  assert.equal(errorMessage({ unexpected: true }), "Couldn't complete that action. Try again.");
});
