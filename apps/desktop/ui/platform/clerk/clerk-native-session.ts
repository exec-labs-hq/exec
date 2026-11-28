/**
 * The single mapping from a loaded Clerk session to native state.
 *
 * Why this is its own module: every caller must publish the same snapshot, so
 * there is exactly one implementation of the mapping here.
 *
 * The native sink is injected rather than imported, following the same seam as
 * `finite-call.ts`: this module is pure policy that tests drive with a fake
 * sink, and `ipc.ts` stays the only place that touches Tauri.
 */
import { clerkTokenExpiresAt } from './clerk-session.js';

/**
 * Exactly the Clerk user fields this module reads.
 *
 * Declared structurally rather than imported so the module can be unit-tested
 * with a plain object, and so a Clerk type change cannot silently widen what
 * the desktop copies into native state.
 */
export interface ClerkSessionUser {
  id: string;
  firstName: string | null;
  lastName: string | null;
  fullName: string | null;
  username: string | null;
  imageUrl: string;
  primaryEmailAddress: {
    emailAddress: string;
    verification?: { status?: string | null } | null;
  } | null;
}

/** The exact payload published to native services. */
export interface NativeSessionPayload {
  authEpoch: number;
  token: string;
  expiresAt: number;
  user: {
    id: string;
    email: string;
    email_verified: boolean;
    display_name: string;
    given_name: string;
    family_name: string;
    avatar_url: string;
  };
}

/** The lifecycle fence acknowledged by the exact accepted native commit. */
export interface NativeSessionReceipt {
  authEpoch: number;
  becameSignedIn: boolean;
}

/** The minimal Clerk surface this module needs, so it stays testable. */
export interface ClerkSessionSource {
  getAuthEpoch?: () => Promise<number>;
  /** Mint a session token. `skipCache` forces a token for the current claims. */
  getToken: (options?: { skipCache?: boolean }) => Promise<string | null>;
  user: ClerkSessionUser;
  /** Publish the mapped snapshot to native services. */
  publish: (payload: NativeSessionPayload) => Promise<void | NativeSessionReceipt>;
}

/** What was published to native services. */
export interface PublishedSession {
  token: string;
  expiresAt: number;
}

/**
 * One renderer's ordered path into native authentication state.
 *
 * This coordinator permits one cached publication at a time and queues one
 * forced publication behind it, so a forced refresh always settles after the
 * background snapshot it supersedes.
 */
export interface NativeSessionPublisher {
  publish: (
    source: ClerkSessionSource,
    options?: { skipCache?: boolean },
  ) => Promise<PublishedSession | null>;
}

interface InFlightPublication {
  forced: boolean;
  promise: Promise<PublishedSession | null>;
}

interface QueuedForcedPublication {
  authEpoch: number;
  userId: string;
  source: ClerkSessionSource;
  options: { skipCache: true };
  resolve: (value: PublishedSession | null) => void;
  reject: (reason: unknown) => void;
}

/** Build a coordinator. Exported so ordering stays covered without a webview. */
export function createNativeSessionPublisher(): NativeSessionPublisher {
  let inFlight: InFlightPublication | null = null;
  let queuedForced: QueuedForcedPublication | null = null;

  const publishOnce = async (
    source: ClerkSessionSource,
    options: { skipCache?: boolean },
    authEpoch: number,
    capturedUserId: string,
    originalAuthEpoch: number,
    accepted: (receipt: void | NativeSessionReceipt, userId: string) => void,
  ): Promise<PublishedSession | null> => {
    const token = await source.getToken(options.skipCache ? { skipCache: true } : undefined);
    if (!token) return null;

    const expiresAt = clerkTokenExpiresAt(token);
    const primaryEmail = source.user.primaryEmailAddress;
    const userId = source.user.id;

    const receipt = await source.publish({
      authEpoch: userId === capturedUserId ? authEpoch : originalAuthEpoch,
      token,
      expiresAt,
      user: {
        id: userId,
        email: primaryEmail?.emailAddress ?? '',
        email_verified: primaryEmail?.verification?.status === 'verified',
        display_name: source.user.fullName ?? source.user.username ?? primaryEmail?.emailAddress ?? '',
        given_name: source.user.firstName ?? '',
        family_name: source.user.lastName ?? '',
        avatar_url: source.user.imageUrl,
      },
    });
    accepted(receipt, userId);
    return { token, expiresAt };
  };

  const start = (
    source: ClerkSessionSource,
    options: { skipCache?: boolean },
    authEpoch: number,
    userId: string,
    originalAuthEpoch: number = authEpoch,
  ): Promise<PublishedSession | null> => {
    let receipt: void | NativeSessionReceipt;
    let publishedUserId: string | undefined;
    const promise = publishOnce(source, options, authEpoch, userId, originalAuthEpoch, (value, actualUserId) => {
      receipt = value;
      publishedUserId = actualUserId;
    });
    const flight: InFlightPublication = { forced: options.skipCache === true, promise };
    inFlight = flight;
    const finish = (): void => {
      if (inFlight !== flight) return;
      inFlight = null;
      const next = queuedForced;
      queuedForced = null;
      if (!next) return;
      const nextEpoch = receipt && typeof receipt === 'object'
        && receipt.becameSignedIn === true && Number.isSafeInteger(receipt.authEpoch)
        && receipt.authEpoch === authEpoch + 1
        && next.authEpoch === authEpoch && next.userId === userId
        && publishedUserId === userId && next.source.user.id === next.userId
        ? receipt.authEpoch : next.authEpoch;
      start(next.source, next.options, nextEpoch, next.userId, next.authEpoch).then(next.resolve, next.reject);
    };
    void promise.then(finish, finish);
    return promise;
  };

  const publish = async (
    source: ClerkSessionSource,
    options: { skipCache?: boolean } = {},
  ): Promise<PublishedSession | null> => {
    const userId = source.user.id;
    const authEpoch = await (source.getAuthEpoch?.() ?? Promise.resolve(0));
    if (!inFlight) return start(source, options, authEpoch, userId);
    if (!options.skipCache || inFlight.forced) return inFlight.promise;
    const queued = queuedForced;
    if (queued) {
      return new Promise<PublishedSession | null>((resolve, reject) => {
        const previousResolve = queued.resolve;
        const previousReject = queued.reject;
        queued.resolve = (value) => {
          previousResolve(value);
          resolve(value);
        };
        queued.reject = (reason) => {
          previousReject(reason);
          reject(reason);
        };
      });
    }
    return new Promise<PublishedSession | null>((resolve, reject) => {
      queuedForced = { source, options: { skipCache: true }, authEpoch, userId, resolve, reject };
    });
  };

  return { publish };
}

const nativeSessionPublisher = createNativeSessionPublisher();

/**
 * Publish the current Clerk session to native services and resolve once Rust
 * has accepted it.
 */
export async function publishNativeSession(
  source: ClerkSessionSource,
  options: { skipCache?: boolean } = {},
): Promise<PublishedSession | null> {
  return nativeSessionPublisher.publish(source, options);
}
