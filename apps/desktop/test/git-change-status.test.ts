import assert from 'node:assert/strict';
import test from 'node:test';
import { visibleGitStatus } from '../ui/features/workspace/changes/model/visible-git-status.js';

test('change rows collapse native Git states to token-colored M U and D', () => {
  assert.deepEqual(visibleGitStatus('U'), { label: 'U', className: 'text-success' });
  assert.deepEqual(visibleGitStatus('A'), { label: 'U', className: 'text-success' });
  assert.deepEqual(visibleGitStatus('M'), { label: 'M', className: 'text-warning' });
  assert.deepEqual(visibleGitStatus('R'), { label: 'M', className: 'text-warning' });
  assert.deepEqual(visibleGitStatus('D'), { label: 'D', className: 'text-danger' });
});
