const REFRESH_SKEW_SECONDS = 15;
const MINIMUM_REFRESH_DELAY_MS = 1_000;

interface JwtPayload {
  exp?: unknown;
  org_id?: unknown;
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
    return typeof payload.org_id === 'string' && payload.org_id ? payload.org_id : null;
  } catch {
    return null;
  }
}

/** Schedule refresh at the token boundary, with enough skew for native handoff. */
export function clerkTokenRefreshDelay(expiresAt: number, nowMs = Date.now()): number {
  return Math.max(MINIMUM_REFRESH_DELAY_MS, expiresAt * 1_000 - nowMs - REFRESH_SKEW_SECONDS * 1_000);
}
