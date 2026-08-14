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
  publishActivatedSession,
  publishNativeSession,
  type NativeSessionPayload,
} from '../ui/shared/clerk-native-session.js';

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

test('the published organization comes from the token claim, not the client view', async () => {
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
  assert.equal(sink.published[0]?.organization.id, 'org_acme');
  assert.equal(
    sink.published[0]?.organization.role,
    'org:admin',
    'the role must match the claimed organization',
  );
  assert.equal(sink.published[0]?.user.email, 'ada@example.test');
  assert.equal(sink.published[0]?.user.email_verified, true);
});

test('a session with no organization publishes no organization context', async () => {
  const sink = recorder();
  const result = await publishNativeSession({
    getToken: async () => tokenFor(null),
    user,
    publish: sink.publish,
  });

  assert.equal(result?.organizationId, null);
  assert.equal(sink.published[0]?.organization.id, null);
  assert.equal(
    sink.published[0]?.organization.role,
    null,
    'a role without an organization is meaningless context',
  );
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
  assert.equal(sink.published.at(-1)?.organization.id, 'org_side');
  assert.equal(sink.published.at(-1)?.organization.role, 'org:member');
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
    assert.notEqual(entry.organization.id, 'org_side', 'no token ever carried the new workspace');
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
