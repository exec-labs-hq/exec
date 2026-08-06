const REFRESH_SKEW_SECONDS = 15;
const MINIMUM_REFRESH_DELAY_MS = 1_000;

interface JwtPayload {
  exp?: unknown;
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

/** Schedule refresh at the token boundary, with enough skew for native handoff. */
export function clerkTokenRefreshDelay(expiresAt: number, nowMs = Date.now()): number {
  return Math.max(MINIMUM_REFRESH_DELAY_MS, expiresAt * 1_000 - nowMs - REFRESH_SKEW_SECONDS * 1_000);
}
