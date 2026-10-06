/**
 * Behavioural tests for publishing a Clerk session to native services.
 *
 * The race these cover is specific: activating a Workspace updates the Clerk
 * client, but the signed `org_id` claim only changes when a new token is
 * minted, and native services only change when that token reaches them.
 * Anything that calls the cloud between those points is answered under the
 * previous Workspace.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createNativeSessionPublisher,
  publishActivatedSession,
  publishNativeSession,
  type NativeSessionPayload,
} from '../ui/platform/clerk/clerk-native-session.js';
import { clerkTokenOrganizationId } from '../ui/platform/clerk/clerk-session.js';

/** Build an unsigned JWT whose payload carries the given claims. */
const tokenFor = (organizationId: string | null): string => {
  const payload = {
    exp: Math.floor(Date.now() / 1000) + 600,
    ...(organizationId ? { org_id: organizationId } : {}),
  };
  const encode = (value: object): string =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'none' })}.${encode(payload)}.signature`;
};

const user = {
  id: 'user_1',
  firstName: 'Ada',
  lastName: 'Lovelace',
  fullName: 'Ada Lovelace',
  username: null,
  imageUrl: 'https://example.test/avatar.png',
  primaryEmailAddress: { emailAddress: 'ada@example.test', verification: { status: 'verified' } },
  organizationMemberships: [
    { organization: { id: 'org_acme' }, role: 'org:admin' },
    { organization: { id: 'org_side' }, role: 'org:member' },
  ],
};

const noWait = async (): Promise<void> => undefined;

/** Collects what would have reached native services. */
const recorder = () => {
  const published: NativeSessionPayload[] = [];
  return {
    published,
    publish: async (payload: NativeSessionPayload): Promise<void> => {
      published.push(payload);
    },
  };
};

test('publication captures the logout fence before requesting a token', async () => {
  const publisher = createNativeSessionPublisher();
  const events: string[] = [];
  let epoch = 7;
  let publishedEpoch: number | undefined;
  await publisher.publish({
    getAuthEpoch: async () => { events.push('epoch'); return epoch; },
    getToken: async () => { events.push('token'); epoch = 8; return tokenFor(null); },
    user,
    publish: async (payload: NativeSessionPayload) => {
      publishedEpoch = (payload as NativeSessionPayload & { authEpoch?: number }).authEpoch;
    },
  });
  assert.deepEqual(events, ['epoch', 'token']);
  assert.equal(publishedEpoch, 7, 'native must receive the fence from before asynchronous token work');
});

test('a queued activation retains its fence across a logout', async () => {
  const publisher = createNativeSessionPublisher();
  let epoch = 4;
  const fences: number[] = [];
  let release: ((token: string) => void) | undefined;
  const delayed = new Promise<string>((resolve) => { release = resolve; });
  const source = {
    getAuthEpoch: async () => epoch,
    user,
    publish: async (payload: NativeSessionPayload) => { fences.push(payload.authEpoch); },
  };
  const background = publisher.publish({ ...source, getToken: async () => delayed });
  const activation = publisher.publish({ ...source, getToken: async () => tokenFor('org_side') }, { skipCache: true });
  await Promise.resolve();
  epoch = 5;
  release?.(tokenFor('org_acme'));
  await Promise.all([background, activation]);
  assert.deepEqual(fences, [4, 4]);
});

test('activation retries retain the original logout fence', async () => {
  const publisher = createNativeSessionPublisher();
  let epoch = 1;
  const fences: number[] = [];
  await publisher.publishActivated({
    getAuthEpoch: async () => epoch,
    getToken: async () => tokenFor('org_acme'),
    user,
    publish: async (payload) => { fences.push(payload.authEpoch); },
  }, 'org_side', async () => { epoch += 1; });
  assert.deepEqual(fences, [1, 1, 1, 1, 1]);
});

test('the published organization is available from the token claim, not a separate client value', async () => {
  // The token still carries org_acme even though a switch to org_side is under
  // way. Publishing anything other than the token's own claim would tell native
  // services something the API would not verify.
  const sink = recorder();
  const result = await publishNativeSession({
    getToken: async () => tokenFor('org_acme'),
    user,
    publish: sink.publish,
  });

  assert.equal(result?.organizationId, 'org_acme');
  assert.equal(sink.published.length, 1);
  assert.equal(clerkTokenOrganizationId(sink.published[0]?.token ?? ''), 'org_acme');
  assert.equal('organization' in (sink.published[0] ?? {}), false);
  assert.equal(sink.published[0]?.user.email, 'ada@example.test');
  assert.equal(sink.published[0]?.user.email_verified, true);
});
test('a session with no organization carries no organization claim', async () => {
  const sink = recorder();
  const result = await publishNativeSession({
    getToken: async () => tokenFor(null),
    user,
    publish: sink.publish,
  });

  assert.equal(result?.organizationId, null);
  assert.equal(clerkTokenOrganizationId(sink.published[0]?.token ?? ''), null);
});

test('activation resolves only once a token carrying the new workspace is published', async () => {
  // Clerk needs a moment before it mints a token for the newly active
  // organization. Resolving on the first attempt is the race.
  const sink = recorder();
  let attempts = 0;
  const settled = await publishActivatedSession(
    {
      getToken: async () => {
        attempts += 1;
        return tokenFor(attempts < 3 ? 'org_acme' : 'org_side');
      },
      user,
      publish: sink.publish,
    },
    'org_side',
    noWait,
  );

  assert.equal(settled, true);
  assert.equal(attempts, 3);
  assert.equal(clerkTokenOrganizationId(sink.published.at(-1)?.token ?? ''), 'org_side');
});

test('activation reports failure rather than proceeding under the old workspace', async () => {
  // If the claim never changes, proceeding would query the cloud as the
  // previous Workspace and report a misleading "not found".
  const sink = recorder();
  const settled = await publishActivatedSession(
    { getToken: async () => tokenFor('org_acme'), user, publish: sink.publish },
    'org_side',
    noWait,
  );

  assert.equal(settled, false);
  assert.ok(sink.published.length > 1, 'activation must retry before giving up');
  for (const entry of sink.published) {
    assert.notEqual(clerkTokenOrganizationId(entry.token), 'org_side', 'no token ever carried the new workspace');
  }
});

test('a session without a token publishes nothing', async () => {
  const sink = recorder();
  const result = await publishNativeSession({
    getToken: async () => null,
    user,
    publish: sink.publish,
  });

  assert.equal(result, null);
  assert.equal(sink.published.length, 0, 'native state must not be cleared by a missing token');
});

test('a forced workspace activation cannot be overwritten by an earlier background refresh', async () => {
  const publisher = createNativeSessionPublisher();
  const sink = recorder();
  let releaseBackground: ((token: string) => void) | undefined;
  const backgroundToken = new Promise<string>((resolve) => { releaseBackground = resolve; });

  const background = publisher.publish({
    getToken: async () => backgroundToken,
    user,
    publish: sink.publish,
  });
  const activation = publisher.publish({
    getToken: async () => tokenFor('org_side'),
    user,
    publish: sink.publish,
  }, { skipCache: true });

  releaseBackground?.(tokenFor('org_acme'));
  await Promise.all([background, activation]);

  assert.equal(sink.published.length, 2);
  assert.equal(clerkTokenOrganizationId(sink.published.at(-1)?.token ?? ''), 'org_side');
});

test('clerkTokenOrganizationId reads organization from both v1 and v2 token claims', () => {
  const encode = (value: object): string => Buffer.from(JSON.stringify(value)).toString('base64url');
  const v1Token = `${encode({ alg: 'none' })}.${encode({ exp: 1234567, org_id: 'org_v1' })}.sig`;
  const v2Token = `${encode({ alg: 'none' })}.${encode({ exp: 1234567, v: 2, o: { id: 'org_v2', rol: 'admin' } })}.sig`;
  const personalToken = `${encode({ alg: 'none' })}.${encode({ exp: 1234567, sub: 'user_1' })}.sig`;

  assert.equal(clerkTokenOrganizationId(v1Token), 'org_v1');
  assert.equal(clerkTokenOrganizationId(v2Token), 'org_v2');
  assert.equal(clerkTokenOrganizationId(personalToken), null);
});
