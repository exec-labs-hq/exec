/**
 * RealtimeCredentials - mints ephemeral realtime secrets via services/api.
 *
 * Feature: 2026-07-27-realtime-voice-host (T12 client side).
 * Decision: planning/decisions/2026-07-27-realtime-voice-host-seam.md, item 9.
 *
 * Voice Input Host never holds a provider key. It authenticates to the Exec API with
 * its normal access token and asks for a short-lived client secret, which the
 * API minted server-side with the real key. That secret is what the realtime
 * host connects with. This is the client half of the endpoint built in T12.
 */

/** The minimal access-token source (VoxAccessTokenHolder satisfies it). */
export interface AccessTokenSource {
  require(minValiditySeconds?: number, timeoutMs?: number): Promise<{ token: string; generation?: number }>;
}

export interface RealtimeCredentialsOptions {
  baseURL: string;
  tokens: AccessTokenSource;
  /** Injected in tests; global fetch in production. */
  fetchImpl?: typeof fetch;
  connectTimeoutMs?: number;
}

export interface RealtimeProfileRequest {
  model: string;
  /** Omitted lets the server choose its configured OpenAI voice. */
  voice?: string;
}

/** The ephemeral secret the host connects with, plus its expiry for rollover. */
export interface RealtimeSecret {
  value: string;
  expiresAt: number;
  model: string;
  voice: string;
  authGeneration?: number;
}

export class RealtimeCredentials {
  private readonly baseURL: string;
  private readonly tokens: AccessTokenSource;
  private readonly fetchImpl: typeof fetch;
  private readonly connectTimeoutMs: number;

  constructor(opts: RealtimeCredentialsOptions) {
    this.baseURL = opts.baseURL.replace(/\/$/, '');
    this.tokens = opts.tokens;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.connectTimeoutMs = opts.connectTimeoutMs ?? 10_000;
  }

  /** Fetch a fresh client secret. Throws on auth failure or an unavailable
   * upstream; the caller surfaces voice as temporarily unavailable. */
  async mint(profile?: RealtimeProfileRequest): Promise<RealtimeSecret> {
    const token = await this.tokens.require(30, this.connectTimeoutMs);
    const response = await this.fetchImpl(`${this.baseURL}/v1/realtime/client_secret`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(profile ?? {}),
    });
    if (!response.ok) {
      throw new Error(`realtime client secret unavailable (status ${response.status})`);
    }
    const body = (await response.json()) as Partial<RealtimeSecret> & { expires_at?: string | number };
    if (!body.value) throw new Error('realtime client secret response had no value');
    return {
      value: body.value,
      expiresAt: parseExpiry(body.expiresAt ?? body.expires_at),
      model: body.model ?? '',
      voice: body.voice ?? '',
      ...(token.generation === undefined ? {} : { authGeneration: token.generation }),
    };
  }
}

function parseExpiry(value: string | number | undefined): number {
  if (typeof value === 'number') return value < 10_000_000_000 ? value * 1000 : value;
  if (typeof value !== 'string') return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}
