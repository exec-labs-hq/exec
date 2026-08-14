/**
 * The single mapping from a loaded Clerk session to native state.
 *
 * Why this is its own module: two callers must publish the same snapshot. The
 * background bridge keeps native services on a fresh token, and Workspace
 * activation must push the *new* token before it calls the cloud through Rust.
 * Duplicating the mapping in both places is how a token and the organization it
 * was minted for drift apart, so there is exactly one implementation here.
 *
 * The native sink is injected rather than imported, following the same seam as
 * `finite-call.ts`: this module is pure policy that tests drive with a fake
 * sink, and `ipc.ts` stays the only place that touches Tauri.
 */
import { clerkTokenExpiresAt, clerkTokenOrganizationId } from './clerk-session.js';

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
  organizationMemberships: ReadonlyArray<{ organization: { id: string }; role: string }>;
}

/** The exact payload published to native services. */
export interface NativeSessionPayload {
  token: string;
  expiresAt: number;
  organization: { id: string | null; role: string | null };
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

/** The minimal Clerk surface this module needs, so it stays testable. */
export interface ClerkSessionSource {
  /** Mint a session token. `skipCache` forces a token for the current claims. */
  getToken: (options?: { skipCache?: boolean }) => Promise<string | null>;
  user: ClerkSessionUser;
  /** Publish the mapped snapshot to native services. */
  publish: (payload: NativeSessionPayload) => Promise<void>;
}

/** What was published to native services. */
export interface PublishedSession {
  token: string;
  expiresAt: number;
  /** The organization carried by the published token, read from its claims. */
  organizationId: string | null;
}

/**
 * Publish the current Clerk session to native services and resolve once Rust
 * has accepted it.
 *
 * The organization is taken from the token's own claim rather than from the
 * client's view of the active organization. Those can disagree for one refresh
 * after a switch, and the claim is what the API will actually verify.
 */
export async function publishNativeSession(
  source: ClerkSessionSource,
  options: { skipCache?: boolean } = {},
): Promise<PublishedSession | null> {
  const token = await source.getToken(options.skipCache ? { skipCache: true } : undefined);
  if (!token) return null;

  const expiresAt = clerkTokenExpiresAt(token);
  const organizationId = clerkTokenOrganizationId(token);
  const membership = organizationId
    ? source.user.organizationMemberships.find(
      (candidate) => candidate.organization.id === organizationId,
    )
    : undefined;
  const primaryEmail = source.user.primaryEmailAddress;

  await source.publish({
    token,
    expiresAt,
    organization: { id: organizationId, role: membership?.role ?? null },
    user: {
      id: source.user.id,
      email: primaryEmail?.emailAddress ?? '',
      email_verified: primaryEmail?.verification?.status === 'verified',
      display_name: source.user.fullName ?? source.user.username ?? primaryEmail?.emailAddress ?? '',
      given_name: source.user.firstName ?? '',
      family_name: source.user.lastName ?? '',
      avatar_url: source.user.imageUrl,
    },
  });
  return { token, expiresAt, organizationId };
}

/** How long activation waits for Clerk to mint a token carrying the new claim. */
const ACTIVATION_CLAIM_ATTEMPTS = 5;
const ACTIVATION_CLAIM_RETRY_MS = 250;

/**
 * Publish a session that provably carries `organizationId`, and resolve only
 * once native services hold it.
 *
 * Clerk's `setActive` updates the client, but the signed `org_id` claim only
 * changes when a new token is minted, and native state only changes when that
 * token reaches Rust. Calling the cloud between those two points is a real race
 * that answers under the *previous* Workspace, which surfaces to the person as
 * a Workspace that cannot be found.
 *
 * This asserts the claim instead of assuming it, and gives up rather than
 * reporting success with a token for the wrong Workspace.
 */
export async function publishActivatedSession(
  source: ClerkSessionSource,
  organizationId: string,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<boolean> {
  for (let attempt = 0; attempt < ACTIVATION_CLAIM_ATTEMPTS; attempt += 1) {
    const published = await publishNativeSession(source, { skipCache: true });
    if (published?.organizationId === organizationId) return true;
    await wait(ACTIVATION_CLAIM_RETRY_MS);
  }
  return false;
}
