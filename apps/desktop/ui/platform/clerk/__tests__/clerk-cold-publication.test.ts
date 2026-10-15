import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  createNativeSessionPublisher,
  type ClerkSessionUser,
  type NativeSessionPayload,
} from '../clerk-native-session.js';
import { clerkTokenOrganizationId } from '../clerk-session.js';

type Receipt = { authEpoch: number; becameSignedIn: boolean };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => { resolve = accept; });
  return { promise, resolve };
}

function token(organizationId = 'org_test'): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'none' })}.${encode({ exp: 4_000_000_000, org_id: organizationId })}.synthetic`;
}

function user(id = 'user_test'): ClerkSessionUser {
  return {
    id, firstName: null, lastName: null, fullName: null, username: null,
    imageUrl: '', primaryEmailAddress: null, organizationMemberships: [],
  };
}

/** Models the existing native epoch check and accepted principal transition. */
function nativeSink(initial: { userId: string; organizationId: string } | null = null) {
  let principal = initial;
  let epoch = 1;
  const attempts: NativeSessionPayload[] = [];
  const accepted: NativeSessionPayload[] = [];
  return {
    attempts, accepted,
    epoch: () => epoch,
    logout: () => { epoch += 1; principal = null; },
    publish: async (payload: NativeSessionPayload): Promise<Receipt> => {
      attempts.push(payload);
      if (payload.authEpoch !== epoch) throw { code: 'auth_stale' };
      const becameSignedIn = principal === null;
      const next = { userId: payload.user.id, organizationId: clerkTokenOrganizationId(payload.token)! };
      if (principal?.userId !== next.userId || principal?.organizationId !== next.organizationId) epoch += 1;
      principal = next;
      accepted.push(payload);
      return { authEpoch: epoch, becameSignedIn };
    },
  };
}

type Sink = ReturnType<typeof nativeSink>;
type PublishSink = (payload: NativeSessionPayload) => Promise<void | Receipt>;

/** Holds the actual background token path until the forced request is queued. */
async function queuedPair(
  sink: Sink,
  options: {
    forcedUser?: ClerkSessionUser; publish?: PublishSink; queuedEpoch?: number;
    forcedToken?: Promise<string>;
  } = {},
) {
  const publisher = createNativeSessionPublisher();
  const backgroundToken = deferred<string>();
  const queuedEpochCaptured = deferred<void>();
  const forcedTokenStarted = deferred<void>();
  let epochReads = 0;
  const getAuthEpoch = async () => {
    epochReads += 1;
    const value = epochReads === 2 ? options.queuedEpoch ?? sink.epoch() : sink.epoch();
    if (epochReads === 2) queuedEpochCaptured.resolve();
    return value;
  };
  const publish = options.publish ?? sink.publish;
  const backgroundSource = {
    getAuthEpoch, getToken: () => backgroundToken.promise, user: user(), publish,
  };
  const forcedSource = {
    getAuthEpoch,
    getToken: async () => { forcedTokenStarted.resolve(); return options.forcedToken ?? token(); },
    user: options.forcedUser ?? user(), publish,
  };
  const background = publisher.publish(backgroundSource);
  const forced = publisher.publish(forcedSource, { skipCache: true });
  const settled = Promise.allSettled([background, forced]);
  await queuedEpochCaptured.promise;
  // Both captured epochs have resolved before releasing the held token.
  await Promise.resolve();
  return {
    settled, backgroundSource, forcedSource, forcedTokenStarted: forcedTokenStarted.promise,
    release: () => backgroundToken.resolve(token()),
    epochReads: () => epochReads,
  };
}

test('an accepted initial principal acknowledges the same-user queued epoch', async () => {
  const sink = nativeSink();
  const pair = await queuedPair(sink);
  pair.release();
  const results = await pair.settled;
  assert.deepEqual(results.map((result) => result.status), ['fulfilled', 'fulfilled']);
  assert.deepEqual(sink.accepted.map((payload) => payload.authEpoch), [1, 2]);
  assert.equal(pair.epochReads(), 2, 'the queue must not recapture current authority');
});

test('logout before the initial commit refuses both captured requests', async () => {
  const sink = nativeSink();
  const pair = await queuedPair(sink);
  sink.logout();
  pair.release();
  assert.deepEqual((await pair.settled).map((result) => result.status), ['rejected', 'rejected']);
  assert.equal(sink.accepted.length, 0);
  assert.deepEqual(sink.attempts.map((payload) => payload.authEpoch), [1, 1]);
});

test('logout after the commit invalidates its acknowledgement', async () => {
  const sink = nativeSink();
  const pair = await queuedPair(sink, {
    publish: async (payload) => {
      const receipt = await sink.publish(payload);
      sink.logout();
      return receipt;
    },
  });
  pair.release();
  assert.deepEqual((await pair.settled).map((result) => result.status), ['fulfilled', 'rejected']);
  assert.equal(sink.accepted.length, 1);
  assert.equal(pair.epochReads(), 2);
});

test('a queued different user cannot reuse the initial acknowledgement', async () => {
  const sink = nativeSink();
  const pair = await queuedPair(sink, { forcedUser: user('other_user') });
  pair.release();
  assert.deepEqual((await pair.settled).map((result) => result.status), ['fulfilled', 'rejected']);
  assert.deepEqual(sink.attempts.map((payload) => payload.authEpoch), [1, 1]);
});

test('queued source identity is captured before later mutable fields change', async () => {
  const sink = nativeSink();
  const pair = await queuedPair(sink, { forcedUser: user('other_user') });
  pair.forcedSource.user.id = 'user_test';
  pair.release();
  assert.deepEqual((await pair.settled).map((result) => result.status), ['fulfilled', 'rejected']);
  assert.deepEqual(sink.attempts.map((payload) => payload.authEpoch), [1, 1]);
});

test('a background source changing principal cannot acknowledge the captured user', async () => {
  const sink = nativeSink();
  const pair = await queuedPair(sink);
  pair.backgroundSource.user.id = 'other_user';
  pair.release();
  assert.deepEqual((await pair.settled).map((result) => result.status), ['fulfilled', 'rejected']);
  assert.equal(sink.accepted[0]?.user.id, 'other_user');
  assert.deepEqual(sink.attempts.map((payload) => payload.authEpoch), [1, 1]);
});

test('a queued source changing away from its captured user cannot adopt the receipt', async () => {
  const sink = nativeSink();
  const pair = await queuedPair(sink);
  pair.forcedSource.user.id = 'other_user';
  pair.release();
  assert.deepEqual((await pair.settled).map((result) => result.status), ['fulfilled', 'rejected']);
  assert.equal(sink.accepted[0]?.user.id, 'user_test');
  assert.deepEqual(sink.attempts.map((payload) => payload.authEpoch), [1, 1]);
});

test('identity changing during the forced token request cannot use acknowledged authority', async () => {
  const sink = nativeSink();
  const forcedToken = deferred<string>();
  const pair = await queuedPair(sink, { forcedToken: forcedToken.promise });
  pair.release();
  await pair.forcedTokenStarted;
  pair.forcedSource.user.id = 'other_user';
  forcedToken.resolve(token());
  assert.deepEqual((await pair.settled).map((result) => result.status), ['fulfilled', 'rejected']);
  assert.deepEqual(sink.attempts.map((payload) => payload.authEpoch), [1, 1]);
  assert.equal(sink.attempts[1]?.user.id, 'other_user');
  assert.equal(sink.accepted.length, 1);
});

test('an organization transition cannot rebase queued authority', async () => {
  const sink = nativeSink({ userId: 'user_test', organizationId: 'previous_org' });
  const pair = await queuedPair(sink);
  pair.release();
  assert.deepEqual((await pair.settled).map((result) => result.status), ['fulfilled', 'rejected']);
  assert.deepEqual(sink.attempts.map((payload) => payload.authEpoch), [1, 1]);
});

test('an already different queued epoch stays intact', async () => {
  const sink = nativeSink();
  const pair = await queuedPair(sink, { queuedEpoch: 2 });
  pair.release();
  assert.deepEqual((await pair.settled).map((result) => result.status), ['fulfilled', 'fulfilled']);
  assert.deepEqual(sink.accepted.map((payload) => payload.authEpoch), [1, 2]);
});

test('a failed publication does not acknowledge the forced queue', async () => {
  const sink = nativeSink();
  const pair = await queuedPair(sink, {
    publish: async (payload) => { sink.attempts.push(payload); throw { code: 'auth_storage_save' }; },
  });
  pair.release();
  assert.deepEqual((await pair.settled).map((result) => result.status), ['rejected', 'rejected']);
  assert.deepEqual(sink.attempts.map((payload) => payload.authEpoch), [1, 1]);
});

for (const receipt of [undefined, null, {}, { authEpoch: 3, becameSignedIn: true },
  { authEpoch: 2, becameSignedIn: 'true' }, { authEpoch: 2, becameSignedIn: false }]) {
  test(`a void or malformed acknowledgement keeps the captured epoch: ${JSON.stringify(receipt)}`, async () => {
    const sink = nativeSink();
    const pair = await queuedPair(sink, {
      publish: async (payload) => {
        await sink.publish(payload);
        return receipt as void | Receipt;
      },
    });
    pair.release();
    assert.deepEqual((await pair.settled).map((result) => result.status), ['fulfilled', 'rejected']);
    assert.deepEqual(sink.attempts.map((payload) => payload.authEpoch), [1, 1]);
  });
}

test('existing void sinks keep the generic ordered publication behavior', async () => {
  const sink = nativeSink();
  const epochs: number[] = [];
  const pair = await queuedPair(sink, { publish: async (payload) => { epochs.push(payload.authEpoch); } });
  pair.release();
  assert.deepEqual((await pair.settled).map((result) => result.status), ['fulfilled', 'fulfilled']);
  assert.deepEqual(epochs, [1, 1]);
});
