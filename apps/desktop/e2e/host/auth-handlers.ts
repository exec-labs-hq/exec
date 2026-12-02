import type { ClerkFapiRequest } from '../../ui/platform/tauri/auth.js';
import type { ServiceError } from '../../ui/platform/tauri/operations.js';
import { handleClerkFapiRequest } from '../fixtures/clerk-fapi.js';
import { isAllowedClerkLogout } from '../fixtures/clerk-logout-route.js';
import type { HostAuthState } from '../fixtures/seed-state.js';
import type { PlaywrightTauriHost } from './tauri-host.js';

const ERROR_COPY: Record<string, string> = {
  auth_storage_read: "Exec couldn't read your saved sign-in. Try again without resetting it.",
  auth_storage_save: "Exec couldn't save your sign-in on this device. Check available disk space and try again.",
  auth_storage_delete: "Exec couldn't remove your saved sign-in. Please try signing out again.",
  auth_storage_invalid: "Your saved sign-in couldn't be opened safely. Reset saved sign-in to continue.",
  auth_logout_pending: 'Finish signing out to continue.',
  auth_stale: 'Your sign-in changed while this request was running. Please try again.',
  stale_session_transition: 'Your sign-in changed while this request was running. Please try again.',
};

function storageError(code: string): ServiceError {
  return {
    code,
    message: ERROR_COPY[code] ?? 'Sign-in is temporarily unavailable. Please try again.',
    retryable: code !== 'auth_storage_invalid' && code !== 'auth_logout_pending',
  };
}
function bindHost(auth: HostAuthState, publishableKey: string): string {
  const encoded = publishableKey.trim().replace(/^pk_(?:test|live)_/, '');
  if (!encoded || encoded === publishableKey.trim()) throw storageError('auth_storage_key_invalid');
  const decoded = Buffer.from(encoded, 'base64').toString('utf8');
  if (!decoded.endsWith('$')) throw storageError('auth_storage_key_invalid');
  const host = decoded.slice(0, -1);
  if (auth.fapiHost && auth.fapiHost !== host) throw storageError('auth_storage_key_invalid');
  auth.fapiHost = host;
  return host;
}
function requireAuthWork(auth: HostAuthState, epoch: number, logout = false): void {
  if (!logout && auth.logoutPending) throw storageError('auth_logout_pending');
  if (auth.transitionGeneration !== epoch) throw storageError('auth_stale');
}
function clearLocked(auth: HostAuthState): boolean {
  auth.transitionGeneration += 1; auth.oauthEpoch = 0; auth.pendingOAuthCallback = null;
  const wasSignedIn = auth.session !== null; auth.session = null;
  return wasSignedIn;
}
function clearClientCredentialLocked(auth: HostAuthState): void {
  auth.transitionGeneration += 1; auth.oauthEpoch = 0; auth.pendingOAuthCallback = null;
  if (auth.fapiHost) auth.clientTokens.delete(auth.fapiHost);
  else auth.clientTokens.clear();
}

export function registerAuthHandlers(host: PlaywrightTauriHost): void {
  const { auth } = host.state;
  host.registerHandler('get_clerk_auth_epoch', async () => auth.transitionGeneration);
  host.registerHandler('get_clerk_client_token', async (args) => {
    if (args.key !== '__clerk_client_jwt') throw storageError('auth_storage_key_invalid');
    const fapiHost = bindHost(auth, String(args.publishable_key ?? ''));
    if (auth.storageReadError) throw storageError('auth_storage_read');
    requireAuthWork(auth, auth.transitionGeneration, false);
    return auth.clientTokens.get(fapiHost) ?? null;
  });
  host.registerHandler('save_clerk_client_token', async (args) => {
    const value = String(args.value ?? '');
    if (args.key !== '__clerk_client_jwt') throw storageError('auth_storage_key_invalid');
    if (!value.trim() || value.length > 65_536) throw storageError('auth_storage_value_invalid');
    const fapiHost = bindHost(auth, String(args.publishable_key ?? ''));
    if (auth.storageSaveError) throw storageError('auth_storage_save');
    requireAuthWork(auth, Number(args.auth_epoch), false);
    auth.clientTokens.set(fapiHost, value);
  });
  host.registerHandler('clear_clerk_client_token', async (args) => {
    if (args.key !== '__clerk_client_jwt') throw storageError('auth_storage_key_invalid');
    bindHost(auth, String(args.publishable_key ?? ''));
    clearClientCredentialLocked(auth);
  });
  host.registerHandler('sync_clerk_session', async (args, webviewLabel) => {
    if (webviewLabel !== 'console' && webviewLabel !== 'auth') {
      throw { code: 'forbidden', message: 'This action is unavailable here.', retryable: false } satisfies ServiceError;
    }
    const session = (args.session ?? {}) as Record<string, any>;
    requireAuthWork(auth, Number(session.auth_epoch), false);
    if (auth.storageSaveError) throw storageError('auth_storage_save');
    const token = String(session.token ?? ''), expiresAt = Number(session.expires_at ?? 0), user = session.user;
    if (!token.trim() || !user?.id?.trim()) throw storageError('invalid_session');
    if (expiresAt <= Math.floor(Date.now() / 1000)) throw storageError('expired_session');
    const becameSignedIn = auth.session === null;
    const prevUserId = auth.session?.user.id ?? null;
    const generation = (auth.session?.generation ?? 0) + 1;
    auth.session = { token, expiresAt, generation, user };
    if (prevUserId !== user.id) auth.transitionGeneration += 1;
    if (becameSignedIn) {
      for (const target of ['console', 'auth'].filter((label) => label !== webviewLabel)) {
        await host.emitTo(target, 'auth:session-changed', {});
      }
    } else if (prevUserId !== user.id) await host.emit('auth:session-changed', {});
    return { authEpoch: auth.transitionGeneration, becameSignedIn };
  });
  host.registerHandler('clear_clerk_session', async (args) => {
    const epoch = Number(args.auth_epoch);
    const expectedUserId = (args.expected_user_id ?? null) as string | null;
    const currentUserId = auth.session?.user.id ?? null;
    if (!auth.logoutPending && auth.transitionGeneration === epoch && (currentUserId === null || currentUserId === expectedUserId)) {
      if (currentUserId !== null && clearLocked(auth)) await host.emit('auth:session-changed', {});
    }
  });
  host.registerHandler('sign_out_clerk', async (args) => {
    bindHost(auth, String(args.publishable_key ?? ''));
    clearLocked(auth); clearClientCredentialLocked(auth);
    auth.logoutPending = true;
    return auth.transitionGeneration;
  });
  host.registerHandler('finish_clerk_sign_out', async (args) => {
    if (!auth.logoutPending || auth.transitionGeneration !== Number(args.auth_epoch)) return;
    clearLocked(auth); auth.logoutPending = false;
    await host.emit('auth:session-changed', {});
  });
  host.registerHandler('clerk_oauth_callback_url', async () => {
    requireAuthWork(auth, auth.transitionGeneration, false);
    auth.oauthEpoch = auth.transitionGeneration;
    return 'exec://auth/callback';
  });
  host.registerHandler('take_clerk_oauth_callback', async () => {
    const cb = auth.pendingOAuthCallback; auth.pendingOAuthCallback = null; return cb;
  });
  host.registerHandler('clerk_fapi_request', async (args) => {
    const request = args.request as ClerkFapiRequest;
    requireAuthWork(auth, Number(request.authEpoch), Boolean(request.logout));
    const fapiHost = bindHost(auth, request.publishableKey);
    const url = new URL(request.url);
    if (url.protocol !== 'https:' || url.hostname !== fapiHost || url.port || url.username || url.password || url.hash) {
      throw storageError('clerk_fapi_forbidden_host');
    }
    if (request.logout && !isAllowedClerkLogout(request.method, url)) throw storageError('clerk_fapi_forbidden_logout');
    const response = handleClerkFapiRequest(host.state.fapi, request);
    const authHeader = response.headers.find(([name]) => name.toLowerCase() === 'authorization')?.[1];
    const clientToken = authHeader?.replace(/^Bearer\s+/i, '');
    if (!request.logout) {
      requireAuthWork(auth, Number(request.authEpoch), false);
      if (clientToken) auth.clientTokens.set(fapiHost, clientToken);
    }
    return response;
  });
  host.registerHandler('reveal_auth_window', async () => undefined);
  host.registerHandler('ensure_and_reveal_auth_window', async () => undefined);
  let ossGemini: string | null = null;
  let ossOpenrouter: string | null = null;
  // Mirrors the native `masked_hint`: no plaintext below 16 characters.
  const mask = (v: string | null) =>
    v === null ? null : [...v].length >= 16 ? `****${[...v].slice(-4).join('')}` : '********';
  const ossStatus = () => ({
    ossMode: host.state.ossMode,
    gemini: { configured: ossGemini !== null, maskedHint: mask(ossGemini), source: ossGemini !== null ? 'saved' : 'none' },
    openrouter: { configured: ossOpenrouter !== null, maskedHint: mask(ossOpenrouter), source: ossOpenrouter !== null ? 'saved' : 'none' },
  });
  host.registerHandler('oss_providers_get', async (_args, webviewLabel) => {
    if (webviewLabel !== 'console') {
      throw { code: 'forbidden', message: 'This action is unavailable here.', retryable: false } satisfies ServiceError;
    }
    return ossStatus();
  });
  host.registerHandler('oss_providers_save', async (args, webviewLabel) => {
    if (webviewLabel !== 'console') {
      throw { code: 'forbidden', message: 'This action is unavailable here.', retryable: false } satisfies ServiceError;
    }
    const patch = typeof args.patch === 'object' && args.patch !== null ? args.patch : {};
    if ('geminiApiKey' in patch) {
      ossGemini = typeof patch.geminiApiKey === 'string' && patch.geminiApiKey.trim() ? patch.geminiApiKey.trim() : null;
    }
    if ('openrouterApiKey' in patch) {
      ossOpenrouter = typeof patch.openrouterApiKey === 'string' && patch.openrouterApiKey.trim() ? patch.openrouterApiKey.trim() : null;
    }
    const next = ossStatus();
    await host.emit('oss:providers_changed', next);
    return next;
  });
  host.registerHandler('sync_oss_session', async (_args, webviewLabel) => {
    if (webviewLabel !== 'console') {
      throw { code: 'forbidden', message: 'This action is unavailable here.', retryable: false } satisfies ServiceError;
    }
    // A shell that is not self-hosted refuses the local session, exactly like the native command.
    if (!host.state.ossMode) {
      throw { code: 'forbidden', message: 'This action is unavailable here.', retryable: false } satisfies ServiceError;
    }
    const becameSignedIn = auth.session === null;
    const generation = (auth.session?.generation ?? 0) + 1;
    auth.session = {
      // The per-user local credential: 64 lower-case hex characters, never a published constant.
      token: 'a'.repeat(64),
      expiresAt: 4_102_444_800,
      generation,
      user: {
        id: 'user_osslocal',
        email: '',
        email_verified: false,
        display_name: 'Local workspace',
        given_name: 'Local',
        family_name: '',
        avatar_url: '',
      },
    };
    return { authEpoch: auth.transitionGeneration, becameSignedIn };
  });

  const updateSnap = (phase: 'idle' | 'up_to_date' | 'unconfigured' = 'up_to_date') => ({
    currentVersion: '0.1.0',
    phase,
    available: null,
    downloadedBytes: 0,
    totalBytes: null,
    canInstallInPlace: true,
    installBlockReason: null,
    checkedAtMs: Date.now(),
    failure: null,
  });
  for (const cmd of ['app_update_status', 'app_update_check', 'app_update_install', 'app_update_cancel'] as const) {
    host.registerHandler(cmd, async (_args, webviewLabel) => {
      if (webviewLabel !== 'console') {
        throw { code: 'forbidden', message: 'Open this action from Exec Console.', retryable: false } satisfies ServiceError;
      }
      if (cmd === 'app_update_install') {
        throw { code: 'invalid_state', message: 'Check for updates before installing.', retryable: false } satisfies ServiceError;
      }
      const snap = updateSnap(cmd === 'app_update_status' ? 'idle' : 'up_to_date');
      if (cmd === 'app_update_check') await host.emit('app:update-status', snap);
      return snap;
    });
  }
}
