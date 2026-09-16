import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const publicPort = read('../ui/features/reviews/public.ts');
const hook = read('../ui/features/reviews/workspace/useWorkspaceReview.ts');
const data = read('../ui/features/reviews/workspace/useWorkspaceReviewData.ts');
const selection = read('../ui/features/reviews/workspace/useWorkspaceReviewSelection.ts');
const catalog = read('../ui/features/reviews/workspace/useWorkspaceReviewHarnessCatalog.ts');
const preferences = read('../ui/features/reviews/workspace/useWorkspaceReviewPreferences.ts');
const submission = read('../ui/features/reviews/workspace/useWorkspaceReviewSubmission.ts');
const findings = read('../ui/features/reviews/model/workspace-review-findings.ts');
const controller = read('../ui/features/workspace/right-panel/useWorkspaceRightPanelController.ts');

test('saved-worktree review lifecycle has one final owner', () => {
  assert.match(publicPort, /useWorkspaceReview.*workspace\/useWorkspaceReview/);
  assert.match(controller, /useWorkspaceReview.*reviews\/public\.js/);
  for (const source of [hook, data, selection, catalog, preferences, submission, findings]) {
    assert.ok(source.split('\n').length < 200);
    assert.doesNotMatch(source, /console\//);
    assert.doesNotMatch(source, /shared\/ipc/);
  }
});

test('review projection stays saved-path only and fences stale requests', () => {
  assert.match(data, /if \(!enabled \|\| !threadId\)/);
  assert.match(data, /let cancelled = false/);
  assert.match(data, /if \(cancelled\) return/);
  assert.match(data, /reviewCurrentTree\(threadId\)/);
  assert.match(data, /new Set\(wanted\)/);
  assert.match(data, /void unlisten\.then\(\(stop\) => stop\(\)\)\.catch\(\(\) => undefined\)/);
  assert.match(hook, /reviewSecretShapedPaths\(paths\)/);
  assert.match(hook, /currentTreeOid/);
  assert.match(findings, /candidate\.every\(\(report\) => reportsDescribeTheSameFinding/);
});

test('review selection preserves bounded admission and error state contracts', () => {
  assert.match(selection, /if \(choices\.length >= MAX_REVIEWERS\) return/);
  assert.match(submission, /if \(inFlight\.current\) return/);
  assert.match(submission, /POLL_ATTEMPTS = 360/);
  assert.match(submission, /review_secret_paths_unconfirmed/);
  assert.match(submission, /if \(isConsentRefusal\(submitError\)\)/);
  assert.match(hook, /secretsAcknowledged: options\?\.secretsAcknowledged \?\? false/);
});
