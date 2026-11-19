import { expect, test } from 'vitest';
import {
  canPagePullRequest,
  canRunPullRequestAction,
  resolvePullRequestHosting,
  safeProviderLink,
} from '../model/hosted-providers.js';
import { noProviderCapabilities } from '../model/provider-capabilities.js';
import { prSnapshot } from './fixtures.js';

test('a missing hosting snapshot cannot authorize creation or hosted reads', () => {
  expect(
    canRunPullRequestAction(null, {
      kind: 'create',
      title: 'Example',
      body: '',
      base: 'main',
      draft: false,
      headOid: 'a'.repeat(40),
    }),
  ).toBe(false);
  expect(canPagePullRequest(null, 'comments')).toBe(false);
  expect(resolvePullRequestHosting(null).capabilities).toEqual(noProviderCapabilities);
});

test('legacy GitHub reads keep full capabilities while other providers require explicit support', () => {
  expect(resolvePullRequestHosting(prSnapshot).capabilities.comments).toBe(true);
  expect(resolvePullRequestHosting({ ...prSnapshot, provider: 'gitea' }).capabilities.comments).toBe(false);
  expect(
    canRunPullRequestAction({ ...prSnapshot, provider: 'gitea' }, { kind: 'comment', number: 12, body: 'hello' }),
  ).toBe(false);
});

test('group and granular permissions both constrain provider review controls', () => {
  const snapshot = {
    ...prSnapshot,
    provider: 'gitlab' as const,
    capabilities: { ...noProviderCapabilities, reviews: true, approve: true, requestChanges: false },
  };
  expect(
    canRunPullRequestAction(snapshot, {
      kind: 'review',
      number: 12,
      event: 'APPROVE',
      body: '',
      headOid: 'a'.repeat(40),
    }),
  ).toBe(true);
  expect(
    canRunPullRequestAction(snapshot, {
      kind: 'review',
      number: 12,
      event: 'REQUEST_CHANGES',
      body: 'Please fix',
      headOid: 'a'.repeat(40),
    }),
  ).toBe(false);
  expect(
    canRunPullRequestAction(
      { ...snapshot, capabilities: { ...snapshot.capabilities, reviews: false } },
      { kind: 'review', number: 12, event: 'APPROVE', body: '', headOid: 'a'.repeat(40) },
    ),
  ).toBe(false);
});

test('provider links stay on the native-selected HTTPS origin without embedded credentials', () => {
  const base = 'https://forge.example:3443/acme/project';
  expect(safeProviderLink('https://forge.example:3443/acme/project/pulls/7', base)).toBe(true);
  for (const url of [
    'javascript:alert(1)',
    'https://evil.example/pulls/7',
    'https://forge.example/acme/project',
    'https://name:secret@forge.example:3443/pulls/7',
    'https://forge.example:3443@evil.example/pulls/7',
    'https://forge.example:3443/\nsecret',
  ])
    expect(safeProviderLink(url, base)).toBe(false);
});
