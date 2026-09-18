/**
 * Native cloud admission requires 30 seconds of token life because one request
 * may take 20 seconds. Refresh ten seconds before that boundary so normal
 * renderer scheduling and IPC handoff cannot expose a known-rejected token.
 */
export const CLERK_TOKEN_REFRESH_LEAD_SECONDS = 40;
const MINIMUM_REFRESH_DELAY_MS = 1_000;

interface JwtPayload {
  exp?: unknown;
  org_id?: unknown;
  o?: {
    id?: unknown;
    rol?: unknown;
  };
}

/** Read the expiry from Clerk's signed JWT without treating decoded claims as verified. */
export function clerkTokenExpiresAt(token: string): number {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) throw new Error('invalid Clerk session token');

  const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(parts[1].length / 4) * 4, '=');
  const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
  const payload = JSON.parse(new TextDecoder().decode(bytes)) as JwtPayload;
  if (typeof payload.exp !== 'number' || !Number.isSafeInteger(payload.exp) || payload.exp <= 0) {
    throw new Error('Clerk session token has no valid expiry');
  }
  return payload.exp;
}

/**
 * Read the active organization claim from Clerk's signed JWT.
 *
 * This is never used to authorize anything: the Go API verifies the signature
 * and derives authorization from the same claim. It exists so the desktop can
 * confirm that a freshly minted token actually carries the organization it just
 * activated, instead of assuming the switch propagated.
 *
 * Supports both Clerk v1 root claims (`org_id`) and Clerk v2 nested claims (`o.id`).
 *
 * Returns null for a token with no organization, and for any token it cannot
 * decode, because an unreadable token must never be reported as a match.
 */
export function clerkTokenOrganizationId(token: string): string | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3 || !parts[1]) return null;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(parts[1].length / 4) * 4, '=');
    const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
    const payload = JSON.parse(new TextDecoder().decode(bytes)) as JwtPayload;
    if (typeof payload.o?.id === 'string' && payload.o.id) {
      return payload.o.id;
    }
    return typeof payload.org_id === 'string' && payload.org_id ? payload.org_id : null;
  } catch {
    return null;
  }
}

/** Schedule refresh at the token boundary, with enough skew for native handoff. */
export function clerkTokenRefreshDelay(expiresAt: number, nowMs = Date.now()): number {
  return Math.max(
    MINIMUM_REFRESH_DELAY_MS,
    expiresAt * 1_000 - nowMs - CLERK_TOKEN_REFRESH_LEAD_SECONDS * 1_000,
  );
}

/**
 * Coalesce refresh work without allowing a cached initial synchronization to
 * swallow a later forced refresh. At most one refresh is active and one forced
 * refresh may wait behind a non-forced call. Requests received while a forced
 * refresh is active share that same promise.
 */
export function createSingleFlightRefresh<T>(
  refresh: (forceRefresh: boolean) => Promise<T>,
): (forceRefresh?: boolean) => Promise<T> {
  let active: { promise: Promise<T>; forced: boolean } | null = null;
  let queuedForced: Promise<T> | null = null;

  const start = (forced: boolean): Promise<T> => {
    const promise = refresh(forced);
    const current = { promise, forced };
    active = current;
    const clear = (): void => {
      if (active === current) active = null;
    };
    void promise.then(clear, clear);
    return promise;
  };

  return (forceRefresh = false): Promise<T> => {
    if (!active) return start(forceRefresh);
    if (!forceRefresh || active.forced) return active.promise;
    if (queuedForced) return queuedForced;

    queuedForced = active.promise
      .catch(() => undefined)
      .then(() => start(true))
      .finally(() => {
        queuedForced = null;
      });
    return queuedForced;
  };
}
