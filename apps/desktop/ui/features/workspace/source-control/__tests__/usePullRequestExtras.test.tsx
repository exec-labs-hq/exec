import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  runPullRequestExtra,
  getPullRequestCheckLog,
} from '../../../../platform/tauri/git/pull-request-extras.js';
import { getPullRequest } from '../../../../platform/tauri/git/pull-requests.js';
import { usePullRequestExtras } from '../runtime/usePullRequestExtras.js';
import { hasUnknownOutcome, sourceControlError } from '../model/error-copy.js';

vi.mock('../../../../platform/tauri/git/pull-request-extras.js', () => ({
  runPullRequestExtra: vi.fn(),
  getPullRequestCheckLog: vi.fn(),
}));
vi.mock('../../../../platform/tauri/git/pull-requests.js', () => ({
  getPullRequest: vi.fn(),
}));
let host: HTMLDivElement;
let root: Root;
let current: ReturnType<typeof usePullRequestExtras>;
const changed = vi.fn(async () => undefined);
const busyChanged = vi.fn();
const repositoryKey = 'github|https://github.com/owner/repo|owner/repo';
function Harness(): React.JSX.Element {
  current = usePullRequestExtras('/repository', 42, changed, busyChanged, repositoryKey);
  return <p>{current.error}</p>;
}
beforeEach(async () => {
  vi.resetAllMocks();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<Harness />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('advanced mutations admit one submission and share busy state with the PR workspace', async () => {
  let finish!: (value: unknown) => void;
  vi.mocked(runPullRequestExtra).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  let first!: Promise<boolean>;
  await act(async () => {
    first = current.run({ kind: 'draft', number: 42 });
    expect(await current.run({ kind: 'draft', number: 42 })).toBe(false);
  });
  expect(runPullRequestExtra).toHaveBeenCalledTimes(1);
  expect(busyChanged).toHaveBeenLastCalledWith(true);
  await act(async () => {
    finish({});
    expect(await first).toBe(true);
  });
  expect(changed).toHaveBeenCalledOnce();
  expect(busyChanged).toHaveBeenLastCalledWith(false);
});

test('an unknown remote outcome fences resubmission until a successful explicit read', async () => {
  vi.mocked(runPullRequestExtra).mockRejectedValueOnce({
    code: 'github_outcome_unknown',
  });
  await act(async () => {
    expect(await current.run({ kind: 'draft', number: 42 })).toBe(false);
  });
  expect(current.uncertain).toBe(true);
  expect(host.textContent).toContain('may have completed');
  await act(async () => {
    expect(await current.run({ kind: 'draft', number: 42 })).toBe(false);
  });
  expect(runPullRequestExtra).toHaveBeenCalledOnce();
  vi.mocked(getPullRequest).mockRejectedValueOnce({
    code: 'github_unavailable',
  });
  await act(async () => {
    expect(await current.resync()).toBe(false);
  });
  expect(current.uncertain).toBe(true);
  vi.mocked(getPullRequest).mockResolvedValueOnce({
    repository: 'owner/repo',
    defaultBranch: 'main',
    pullRequest: null,
  });
  await act(async () => {
    expect(await current.resync()).toBe(true);
  });
  expect(current.uncertain).toBe(false);
});

test('a refresh failure does not misreport an accepted mutation or repeat it', async () => {
  vi.mocked(runPullRequestExtra).mockResolvedValueOnce({});
  changed.mockRejectedValueOnce(new Error('refresh failed'));
  await act(async () => {
    expect(await current.run({ kind: 'draft', number: 42 })).toBe(true);
  });
  expect(runPullRequestExtra).toHaveBeenCalledOnce();
  expect(host.textContent).toContain('action completed');
});

test('workflow logs remain bounded excerpts and cannot overlap another action', async () => {
  vi.mocked(getPullRequestCheckLog).mockResolvedValueOnce({
    text: 'Build failed at the focused regression',
    truncated: true,
  });
  await act(async () => {
    expect(await current.readLog(123)).toBe(true);
  });
  expect(getPullRequestCheckLog).toHaveBeenCalledWith('/repository', 42, 123, repositoryKey);
  expect(current.log?.truncated).toBe(true);
  expect(runPullRequestExtra).not.toHaveBeenCalled();
});

test('error copy uses known recovery codes and never raw command output', () => {
  expect(
    sourceControlError({
      code: 'repository_changed',
      message: 'private command output',
    }),
  ).toContain('repository changed');
  expect(sourceControlError(new Error('private command output'))).not.toContain(
    'private command output',
  );
});

test('every code the GitHub backend emits has recovery copy, never the generic fallback', () => {
  for (const code of [
    'github_head_changed',
    'github_pr_changed',
    'github_timeout',
    'github_not_found',
    'github_file_missing',
    'github_diff_limit',
  ]) {
    expect(sourceControlError({ code, message: 'private' }), code).not.toBe(
      "Couldn't complete that action. Try again.",
    );
  }
});

test('an unanswered host command is an unknown outcome that blocks blind retries', () => {
  expect(hasUnknownOutcome({ code: 'host_unresponsive' })).toBe(true);
  expect(hasUnknownOutcome({ code: 'github_head_changed' })).toBe(false);
});

test('an ordinary Git failure names what to check for the action that failed', () => {
  const failed = { code: 'process_failed', message: 'private stderr' };
  expect(sourceControlError(failed, 'push')).toContain('newer commits');
  expect(sourceControlError(failed, 'commit')).toContain('commit hook');
  expect(sourceControlError(failed)).toBe("Couldn't complete that action. Try again.");
  expect(sourceControlError({ code: 'idle_timed_out', message: 'x' }, 'push')).toContain('stopped responding');
});
