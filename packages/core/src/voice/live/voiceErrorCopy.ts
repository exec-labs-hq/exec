/**
 * User-facing voice error classifier.
 *
 * Maps low-level network, WebSocket, auth, and upstream provider errors onto plain,
 * actionable sentences that obey `docs/architecture/error-ux.md` (no internal jargon,
 * no em-dashes, no raw stack/socket strings).
 */

export const VOICE_DEFAULT_UNAVAILABLE = "Voice isn't available right now. You can keep using text.";
export const VOICE_OFFLINE_MESSAGE = 'No internet connection. Check your network and try again.';
export const VOICE_TIMEOUT_MESSAGE = 'Voice took too long to connect. Check your connection and try again.';
export const VOICE_AUTH_MESSAGE = "Voice couldn't verify your session. Try again.";
export const VOICE_BUSY_MESSAGE = 'Voice is busy right now. Try again in a moment.';
export const VOICE_DROPPED_MESSAGE = 'Voice connection dropped. Check your internet and try again.';

const OFFLINE_PATTERNS = [
  'enotfound',
  'eai_again',
  'enetunreach',
  'ehostunreach',
  'econnrefused',
  'econnreset',
  'enetdown',
  'err_network',
  'network error',
  'fetch failed',
  'offline',
  'socket hang up',
];

const TIMEOUT_PATTERNS = [
  'took too long',
  'etimedout',
  'und_err_connect_timeout',
  'timed out',
  'timeout',
];

const AUTH_PATTERNS = [
  'signed_out',
  'auth_refresh_timeout',
  'unauthorized',
  'forbidden',
  '401',
  '403',
  'unauthenticated',
];

const BUSY_PATTERNS = [
  'voice_busy',
  'already running in other windows',
  'rate_limit',
  'rate limit',
  'resource_exhausted',
  'quota',
  '429',
  'backpressure',
];

export function classifyVoiceFailure(reason: unknown, fallback = VOICE_DEFAULT_UNAVAILABLE): string {
  const raw = reason instanceof Error
    ? `${reason.name} ${reason.message} ${(reason as { code?: unknown }).code ?? ''}`
    : typeof reason === 'string'
      ? reason
      : reason && typeof reason === 'object'
        ? `${(reason as { code?: unknown }).code ?? ''} ${(reason as { message?: unknown }).message ?? ''}`
        : '';
  const lower = raw.toLowerCase();
  if (!lower.trim()) return fallback;
  if (AUTH_PATTERNS.some((p) => lower.includes(p))) return VOICE_AUTH_MESSAGE;
  if (BUSY_PATTERNS.some((p) => lower.includes(p))) return VOICE_BUSY_MESSAGE;
  if (OFFLINE_PATTERNS.some((p) => lower.includes(p))) return VOICE_OFFLINE_MESSAGE;
  if (TIMEOUT_PATTERNS.some((p) => lower.includes(p))) return VOICE_TIMEOUT_MESSAGE;
  if (lower.includes('connection_lost') || lower.includes('connection was lost')) return VOICE_DROPPED_MESSAGE;
  return fallback;
}
