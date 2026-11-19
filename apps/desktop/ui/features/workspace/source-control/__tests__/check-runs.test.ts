import { expect, test } from 'vitest';
import { pullRequestRunIds } from '../components/PullRequestCheckTools.js';

const check = (detailsUrl: string) => ({ name: 'Tests', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl });
test('GitHub workflow diagnostics deduplicate runs and refuse foreign or unsafe links', () => {
  expect(pullRequestRunIds({ provider: 'github', webBase: 'https://github.com/owner/repo', checks: [
    check('https://github.com/owner/repo/actions/runs/42/job/3'),
    check('https://github.com/owner/repo/actions/runs/42'),
    check('https://foreign.test/owner/repo/actions/runs/19'),
    check('javascript:alert(1)'),
  ] })).toEqual([42]);
});
test('GitLab diagnostics require a pipeline from the selected hosting project', () => {
  expect(pullRequestRunIds({ provider: 'gitlab', webBase: 'https://git.example.test/group/repo', checks: [
    check('https://git.example.test/group/repo/-/pipelines/17'),
    check('https://git.example.test/GROUP/REPO/-/pipelines/18'),
    check('https://git.example.test/other/repo/-/pipelines/19'),
    check('https://foreign.test/group/repo/-/pipelines/20'),
    check('https://git.example.test/group/repo/-/pipelines/9007199254740993'),
  ] })).toEqual([17,18]);
});
