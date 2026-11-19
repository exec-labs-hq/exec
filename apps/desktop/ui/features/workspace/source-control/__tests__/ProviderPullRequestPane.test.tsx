import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { PullRequestPane } from '../components/PullRequestPane.js';
import { prSnapshot } from './fixtures.js';
import { noProviderCapabilities } from '../model/provider-capabilities.js';
import type { PullRequestProvider } from '../../../../platform/tauri/git/pull-request-types.js';
const api = vi.hoisted(() => ({ get: vi.fn(), run: vi.fn(), page: vi.fn() }));
vi.mock('../../../../platform/tauri/git/pull-requests.js', () => ({
  getPullRequest: api.get,
  runPullRequestAction: api.run,
  getPullRequestPage: api.page,
}));
vi.mock('../components/PullRequestExtras.js', () => ({ PullRequestExtras: () => null }));
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  api.get.mockReset();
  api.run.mockReset();
  api.page.mockReset();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('a deferred provider hides hosted controls and keeps local Git guidance visible', async () => {
  api.get.mockRejectedValue({ code: 'provider_not_enabled', message: 'Deferred provider' });
  await act(async () => root.render(<PullRequestPane rootPath="/repo" base="main" />));
  expect(host.textContent).toContain('will be introduced in a future update');
  expect(host.textContent).toContain('Local Git remains available');
  expect(host.querySelector('[aria-label="Open another pull request"]')).toBeNull();
  expect(host.querySelector('[aria-label="Refresh pull request"]')).toBeNull();
  expect(host.querySelector('input, textarea')).toBeNull();
  expect(api.run).not.toHaveBeenCalled();
  expect(api.page).not.toHaveBeenCalled();
});

test('refreshing to a deferred provider clears the previously displayed GitHub request', async () => {
  api.get.mockResolvedValueOnce(prSnapshot).mockRejectedValue({ code: 'provider_not_enabled' });
  await act(async () => root.render(<PullRequestPane rootPath="/repo" base="main" />));
  expect(host.textContent).toContain('Improve project navigation');
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Refresh pull request"]')!.click());
  expect(host.textContent).not.toContain('Improve project navigation');
  expect(host.textContent).toContain('Local Git remains available');
  expect(host.querySelector('input, textarea')).toBeNull();
});

test('changing to GitHub can recheck hosting availability without reopening the project', async () => {
  api.get.mockRejectedValueOnce({ code: 'provider_not_enabled' }).mockResolvedValue(prSnapshot);
  await act(async () => root.render(<PullRequestPane rootPath="/repo" base="main" />));
  const refresh = host.querySelector<HTMLButtonElement>('[aria-label="Check hosting availability"]');
  expect(refresh).not.toBeNull();
  await act(async () => refresh!.click());
  expect(host.textContent).toContain('Improve project navigation');
  expect(host.textContent).not.toContain('will be introduced in a future update');
});

test.each(['bitbucket', 'azureDevops', 'gitea'] as PullRequestProvider[])(
  '%s metadata exposes a safe provider link without unsupported review actions',
  async (provider) => {
    const webBase = 'https://forge.example/acme/project';
    api.get.mockResolvedValue({
      ...prSnapshot,
      provider,
      webBase,
      capabilities: { ...noProviderCapabilities, draft: true },
      pullRequest: { ...prSnapshot.pullRequest!, url: webBase + '/pulls/12' },
    });
    await act(async () => root.render(<PullRequestPane rootPath="/repo" base="main" />));
    expect(host.textContent).toContain('Improve project navigation');
    expect(host.querySelector(`a[href="${webBase}/pulls/12"]`)).not.toBeNull();
    for (const text of [
      'Add comment',
      'Submit review',
      'Merge pull request',
      'Manage pull request',
      'More review tools',
    ])
      expect(host.textContent).not.toContain(text);
    expect(api.run).not.toHaveBeenCalled();
  },
);

test('GitLab approval support never exposes unsupported formal request changes', async () => {
  api.get.mockResolvedValue({
    ...prSnapshot,
    provider: 'gitlab',
    webBase: 'https://gitlab.com/acme/project',
    capabilities: { ...noProviderCapabilities, comments: true, reviews: true, approve: true, requestChanges: false },
  });
  await act(async () => root.render(<PullRequestPane rootPath="/repo" base="main" />));
  await act(async () =>
    [...host.querySelectorAll('button')].find((button) => button.textContent === 'Write a review')!.click(),
  );
  const select = host.querySelector<HTMLButtonElement>('[aria-label="Review decision"]')!;
  await act(async () => select.click());
  const options = [...document.querySelectorAll('[role="option"]')].map((option) => option.textContent ?? '');
  expect(options.some((text) => text.includes('Approve'))).toBe(true);
  expect(options.some((text) => text.includes('Request changes'))).toBe(false);
  expect(host.textContent).not.toContain('GitHub');
});

test('Gitea creation hides draft controls and keeps the provider default base', async () => {
  api.get.mockResolvedValue({
    ...prSnapshot,
    provider: 'gitea',
    defaultBranch: 'trunk',
    webBase: 'https://gitea.com/acme/project',
    capabilities: noProviderCapabilities,
    pullRequest: null,
  });
  await act(async () => root.render(<PullRequestPane rootPath="/repo" base="" headOid={'a'.repeat(40)} published />));
  expect(host.querySelector('input[type="checkbox"]')).toBeNull();
  expect([...host.querySelectorAll('input')].some((input) => input.value === 'trunk')).toBe(true);
  expect(host.textContent).toContain('Create pull request');
});

test('a GitLab project merge policy only offers its supported methods', async () => {
  api.get.mockResolvedValue({
    ...prSnapshot,
    provider: 'gitlab',
    webBase: 'https://gitlab.com/acme/project',
    capabilities: { ...noProviderCapabilities, merge: true, mergeMethods: ['squash'] },
  });
  await act(async () => root.render(<PullRequestPane rootPath="/repo" base="main" />));
  await act(async () =>
    [...host.querySelectorAll('button')].find((button) => button.textContent === 'Manage pull request')!.click(),
  );
  const select = host.querySelector<HTMLButtonElement>('[aria-label="Merge method"]')!;
  await act(async () => select.click());
  const options = [...document.querySelectorAll('[role="option"]')].map((option) => option.textContent?.trim());
  expect(options).toEqual(['Squash and merge']);
  expect(select.textContent).toContain('Squash and merge');
});

test('Gitea creation submits a published head with draft false through the pinned identity', async () => {
  api.get.mockResolvedValue({
    ...prSnapshot,
    provider: 'gitea',
    defaultBranch: 'trunk',
    webBase: 'https://gitea.com/acme/project',
    capabilities: noProviderCapabilities,
    pullRequest: null,
  });
  await act(async () => root.render(<PullRequestPane rootPath="/repo" base="" headOid={'a'.repeat(40)} published />));
  await act(async () => {
    const title = host.querySelector<HTMLInputElement>('[aria-label="Pull request title"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(title, 'Make navigation clear');
    title.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () =>
    [...host.querySelectorAll('button')].find((button) => button.textContent === 'Create pull request')!.click(),
  );
  expect(api.run).toHaveBeenCalledWith(
    '/repo',
    {
      kind: 'create',
      title: 'Make navigation clear',
      body: '',
      base: 'trunk',
      draft: false,
      headOid: 'a'.repeat(40),
    },
    prSnapshot.repositoryKey,
  );
});
