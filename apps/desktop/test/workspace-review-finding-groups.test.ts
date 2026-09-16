import assert from 'node:assert/strict';
import test from 'node:test';

import {
  groupWorkspaceReviewFindings,
  type WorkspaceReviewFindingGroup,
} from '../ui/features/reviews/model/workspace-review-findings.js';
import type { WorkspaceReviewComment } from '../ui/entities/workspace/model/review.js';

function finding(overrides: Partial<WorkspaceReviewComment> = {}): WorkspaceReviewComment {
  return {
    id: 'run-codex:one',
    runId: 'run-codex',
    path: 'src/auth/retry.ts',
    startLine: 42,
    endLine: 58,
    severity: 'high',
    title: 'Retry loop has no upper bound',
    body: 'A failed dependency can keep consuming a worker forever.\n\nImpact: Queued work can never recover.\n\nFix: Stop after a bounded number of attempts.',
    harnessId: 'codex',
    modelId: 'gpt-5.6',
    ...overrides,
  };
}

function reports(groups: readonly WorkspaceReviewFindingGroup[]): number[] {
  return groups.map((group) => group.reports.length);
}

test('overlapping same-file findings with similar normalized title and body become one consensus finding', () => {
  const codex = finding();
  const pi = finding({
    id: 'run-pi:one',
    runId: 'run-pi',
    startLine: 48,
    endLine: 61,
    title: 'Retry loop has no retry bound',
    body: 'A failed dependency can keep consuming workers forever.\n\nImpact: Queued work cannot recover.\n\nFix: Stop after a bounded number of retry attempts.',
    harnessId: 'pi',
    modelId: 'claude-opus-5',
  });

  const groups = groupWorkspaceReviewFindings([codex, pi]);

  assert.deepEqual(reports(groups), [2]);
  assert.equal(groups[0]?.path, 'src/auth/retry.ts');
  assert.equal(groups[0]?.startLine, 42);
  assert.equal(groups[0]?.endLine, 61);
  assert.deepEqual(groups[0]?.reports.map((report) => report.harnessId), ['codex', 'pi']);
});

test('similar findings remain separate when their line ranges do not overlap', () => {
  const groups = groupWorkspaceReviewFindings([
    finding({ startLine: 42, endLine: 58 }),
    finding({ id: 'run-pi:one', runId: 'run-pi', startLine: 80, endLine: 91, harnessId: 'pi' }),
  ]);

  assert.deepEqual(reports(groups), [1, 1]);
});

test('overlapping findings remain separate when their title and body describe different concerns', () => {
  const groups = groupWorkspaceReviewFindings([
    finding(),
    finding({
      id: 'run-pi:one',
      runId: 'run-pi',
      title: 'Error response exposes credential material',
      body: 'The response serializes an authorization value into a client-visible error.\n\nImpact: Credentials can be disclosed to callers.\n\nFix: Redact the value before constructing the response.',
      harnessId: 'pi',
      modelId: 'claude-opus-5',
    }),
  ]);

  assert.deepEqual(reports(groups), [1, 1]);
});

test('same text in different files and range-less findings are never grouped', () => {
  const groups = groupWorkspaceReviewFindings([
    finding(),
    finding({ id: 'run-pi:one', runId: 'run-pi', path: 'src/jobs/retry.ts', harnessId: 'pi' }),
    finding({ id: 'run-claude:one', runId: 'run-claude', path: null, startLine: null, endLine: null, harnessId: 'claude' }),
  ]);

  assert.deepEqual(reports(groups), [1, 1, 1]);
});

test('a consensus group has a stable id, the highest severity, and preserves all raw reports', () => {
  const first = finding({ severity: 'med', id: 'run-codex:one' });
  const second = finding({
    severity: 'high',
    id: 'run-pi:one',
    runId: 'run-pi',
    startLine: 48,
    endLine: 61,
    title: 'Retry loop has no retry bound',
    body: 'A failed dependency can keep consuming workers forever.\n\nImpact: Queued work cannot recover.\n\nFix: Stop after a bounded number of retry attempts.',
    harnessId: 'pi',
  });

  const forward = groupWorkspaceReviewFindings([first, second]);
  const reverse = groupWorkspaceReviewFindings([second, first]);

  assert.equal(forward[0]?.id, 'review-group:run-codex:one|run-pi:one');
  assert.equal(forward[0]?.id, reverse[0]?.id);
  assert.equal(forward[0]?.severity, 'high');
  assert.equal(forward[0]?.reports.length, 2);
  assert.equal(forward[0]?.representative.id, first.id, 'existing display order selects the source-view address');
});
