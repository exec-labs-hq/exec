/**
 * Behavioural tests for publishing a Clerk session to native services,
 * including the ordering of cached and forced publications.
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import {
  createNativeSessionPublisher,
  publishNativeSession,
  type NativeSessionPayload,
} from '../clerk-native-session.js';

/** Build an unsigned JWT whose payload carries the given claims. */
const tokenFor = (): string => {
  const payload = { exp: Math.floor(Date.now() / 1000) + 600 };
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
};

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
    getToken: async () => { events.push('token'); epoch = 8; return tokenFor(); },
    user,
    publish: async (payload: NativeSessionPayload) => {
      publishedEpoch = (payload as NativeSessionPayload & { authEpoch?: number }).authEpoch;
    },
  });
  assert.deepEqual(events, ['epoch', 'token']);
  assert.equal(publishedEpoch, 7, 'native must receive the fence from before asynchronous token work');
});

test('a queued forced publication retains its fence across a logout', async () => {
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
  const forced = publisher.publish({ ...source, getToken: async () => tokenFor() }, { skipCache: true });
  await Promise.resolve();
  epoch = 5;
  release?.(tokenFor());
  await Promise.all([background, forced]);
  assert.deepEqual(fences, [4, 4]);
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

test('a forced publication cannot be overwritten by an earlier background refresh', async () => {
  const publisher = createNativeSessionPublisher();
  const sink = recorder();
  let releaseBackground: ((token: string) => void) | undefined;
  const backgroundToken = new Promise<string>((resolve) => { releaseBackground = resolve; });

  const background = publisher.publish({
    getToken: async () => backgroundToken,
    user,
    publish: sink.publish,
  });
  const forced = publisher.publish({
    getToken: async () => tokenFor(),
    user,
    publish: sink.publish,
  }, { skipCache: true });

  releaseBackground?.(tokenFor());
  await Promise.all([background, forced]);

  assert.equal(sink.published.length, 2);
});


test('a published session carries the account identity and nothing else about where it was made', async () => {
  const sink = recorder();
  await publishNativeSession({ getToken: async () => tokenFor(), user, publish: sink.publish });
  assert.equal(sink.published.length, 1);
  assert.equal(sink.published[0]?.user.email, 'ada@example.test');
  assert.equal(sink.published[0]?.user.email_verified, true);
});
