import type { ClerkFapiRequest, ClerkFapiResponse } from '../../ui/platform/tauri/auth.js';
import { hasClerkClientCredential } from './clerk-credentials.js';

export interface ClerkMembershipSeed {
  organizationId: string;
  name: string;
  slug: string;
  role: 'org:admin' | 'org:member';
}

export interface ClerkFapiState {
  signedIn: boolean;
  userId: string;
  email: string;
  firstName: string;
  lastName: string;
  fullName: string;
  avatarUrl: string;
  sessionId: string;
  clientToken: string;
  activeOrganizationId: string | null;
  activeOrganizationRole: 'org:admin' | 'org:member' | null;
  memberships: ClerkMembershipSeed[];
  expectedNonce: string;
  offlineRevocationFailure: boolean;
  oauthStartFailure: boolean;
  tokenCounter: number;
  updatedAtMs: number;
}

const b64Url = (json: unknown): string =>
  Buffer.from(JSON.stringify(json), 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');

export function mintClerkSessionJwt(state: ClerkFapiState, nowSec = Math.floor(Date.now() / 1000)): string {
  const orgId = state.activeOrganizationId;
  const orgRole = orgId ? (state.activeOrganizationRole ?? 'org:admin') : null;
  const claims: Record<string, unknown> = {
    sub: state.userId,
    sid: state.sessionId,
    iat: nowSec - 10,
    exp: nowSec + 3600,
    nbf: nowSec - 10,
    iss: 'https://clerk.exec.test',
    jti: `tok_${++state.tokenCounter}`,
    ...(orgId ? { org_id: orgId, org_role: orgRole, o: { id: orgId, rol: orgRole } } : {}),
  };
  return `${b64Url({ alg: 'RS256', typ: 'JWT' })}.${b64Url(claims)}.e2e_sig_${state.tokenCounter}`;
}

function buildUserPayload(s: ClerkFapiState) {
  const now = s.updatedAtMs;
  const pubUser = {
    user_id: s.userId, first_name: s.firstName, last_name: s.lastName,
    image_url: s.avatarUrl, has_image: false, identifier: s.email,
  };
  return {
    object: 'user', id: s.userId, external_id: null, username: 'ada',
    first_name: s.firstName, last_name: s.lastName, full_name: s.fullName,
    image_url: s.avatarUrl, has_image: false,
    primary_email_address_id: 'idn_email_1', primary_phone_number_id: null, primary_web3_wallet_id: null,
    password_enabled: true, two_factor_enabled: false, totp_enabled: false, backup_code_enabled: false,
    create_organization_enabled: true, create_organizations_limit: 10, delete_self_enabled: true,
    public_metadata: {}, unsafe_metadata: {},
    email_addresses: [{
      object: 'email_address', id: 'idn_email_1', email_address: s.email, linked_to: [],
      verification: { status: 'verified', strategy: 'oauth_github', attempts: 1, expire_at: now + 86_400_000 },
    }],
    phone_numbers: [], web3_wallets: [], external_accounts: [], passkeys: [], enterprise_accounts: [],
    organization_memberships: s.memberships.map((m, idx) => ({
      object: 'organization_membership', id: `orgmem_${idx + 1}`, role: m.role,
      role_name: m.role === 'org:admin' ? 'Admin' : 'Member', permissions: [], public_metadata: {},
      created_at: now - 60_000, updated_at: now, public_user_data: pubUser,
      organization: {
        object: 'organization', id: m.organizationId, name: m.name, slug: m.slug,
        image_url: '', has_image: false, members_count: 2, pending_invitations_count: 0,
        max_allowed_memberships: 100, admin_delete_enabled: true, public_metadata: {},
        created_at: now - 60_000, updated_at: now,
      },
    })),
    last_sign_in_at: now, created_at: now - 86_400_000, updated_at: now,
  };
}

function buildSessionPayload(s: ClerkFapiState) {
  const now = s.updatedAtMs;
  return {
    object: 'session', id: s.sessionId, status: 'active',
    expire_at: now + 86_400_000, abandon_at: now + 604_800_000, last_active_at: now,
    last_active_organization_id: s.activeOrganizationId, actor: null,
    user: buildUserPayload(s),
    public_user_data: {
      first_name: s.firstName, last_name: s.lastName, image_url: s.avatarUrl,
      has_image: false, identifier: s.email, user_id: s.userId,
    },
    last_active_token: { object: 'token', jwt: mintClerkSessionJwt(s) },
    created_at: now - 3600_000, updated_at: now,
  };
}

function buildClientPayload(s: ClerkFapiState, authenticated: boolean, signInAttempt: Record<string, unknown> | null = null) {
  const now = s.updatedAtMs;
  const active = authenticated && s.signedIn;
  return {
    object: 'client', id: 'client_e2e_1',
    sessions: active ? [buildSessionPayload(s)] : [],
    sign_in: signInAttempt, sign_up: null,
    last_active_session_id: active ? s.sessionId : null,
    cookie_expires_at: null, created_at: now - 3600_000, updated_at: now,
  };
}

const E2E_BASE_URL = `http://127.0.0.1:${process.env.EXEC_E2E_PORT || 4173}`;

const ENVIRONMENT_PAYLOAD = {
  auth_config: { object: 'auth_config', id: 'aac_e2e_1', single_session_mode: true },
  display_config: {
    object: 'display_config', id: 'display_config_e2e_1', instance_environment_type: 'development',
    application_name: 'Exec', preferred_sign_in_strategy: 'oauth',
    captcha_oauth_bypass: ['oauth_github', 'oauth_google'],
    sign_in_url: `${E2E_BASE_URL}/auth/`, sign_up_url: `${E2E_BASE_URL}/auth/`,
    home_url: `${E2E_BASE_URL}/console.html`,
  },
  user_settings: {
    attributes: {
      email_address: {
        enabled: true, required: true, used_for_first_factor: true,
        first_factors: ['oauth_github', 'oauth_google'], used_for_second_factor: false,
        second_factors: [], verifications: ['oauth_github', 'oauth_google'], verify_at_sign_up: true,
      },
    },
    social: {
      oauth_github: { enabled: true, required: false, authenticatable: true, strategy: 'oauth_github', not_selectable: false },
      oauth_google: { enabled: true, required: false, authenticatable: true, strategy: 'oauth_google', not_selectable: false },
    },
    actions: { delete_self: true, create_organization: true },
  },
  organization_settings: {
    enabled: true, max_allowed_memberships: 20, force_organization_selection: false,
    actions: { admin_delete: true },
    domains: { enabled: true, enrollment_modes: ['manual_invitation'], default_role: 'org:member' },
  },
  maintenance_mode: false,
};

function parseBodyParams(body: string | null): Record<string, string> {
  if (!body) return {};
  try {
    const parsed = JSON.parse(body);
    if (parsed && typeof parsed === 'object') {
      return Object.fromEntries(Object.entries(parsed).map(([k, v]) => [k, String(v ?? '')]));
    }
  } catch { /* fallthrough */ }
  return Object.fromEntries(new URLSearchParams(body).entries());
}

export function handleClerkFapiRequest(state: ClerkFapiState, request: ClerkFapiRequest): ClerkFapiResponse {
  const url = new URL(request.url);
  const path = url.pathname;
  const overrides = url.searchParams.getAll('_method');
  const method = request.method.toUpperCase() === 'POST' && overrides.length === 1 && overrides[0] === 'DELETE'
    ? 'DELETE' : request.method.toUpperCase();
  const deleteRevocation = method === 'DELETE' && /^\/v1\/client(?:\/(?:[^/]+\/)?sessions)?$/.test(path);
  const authenticated = state.signedIn && hasClerkClientCredential(state, request);
  state.updatedAtMs += 10;

  const jsonResponse = (payload: unknown, status = 200, withAuth = authenticated): ClerkFapiResponse => {
    const headers: [string, string][] = [['content-type', 'application/json']];
    if (withAuth && state.clientToken) headers.push(['authorization', `Bearer ${state.clientToken}`]);
    return { status, headers, body: JSON.stringify(payload) };
  };

  if (path.endsWith('/v1/environment')) return jsonResponse(ENVIRONMENT_PAYLOAD, 200, false);

  const protectedRoute = path === '/v1/me' || path.startsWith('/v1/me/')
    || path === '/v1/client/sessions' || path.startsWith('/v1/client/sessions/')
    || deleteRevocation;
  if (protectedRoute && !authenticated) {
    return jsonResponse({ errors: [{ code: 'authentication_invalid', message: 'Sign in to continue.' }] }, 401, false);
  }
  if (path === '/v1/me') return jsonResponse({ response: buildUserPayload(state) });

  if (
    deleteRevocation
    || (method === 'POST' && /^\/v1\/client\/sessions\/[^/]+\/(?:remove|end)$/.test(path))
  ) {
    if (state.offlineRevocationFailure) {
      return jsonResponse({ errors: [{ code: 'network_error', message: 'Offline', long_message: 'Offline' }] }, 503, false);
    }
    state.signedIn = false;
    return jsonResponse({ response: { object: 'session', id: state.sessionId, status: 'removed' }, client: buildClientPayload(state, false) }, 200, false);
  }

  if (path === '/v1/client' && (method === 'GET' || method === 'PUT' || method === 'POST')) {
    const client = buildClientPayload(state, authenticated);
    return jsonResponse({ response: client, client });
  }

  if (path === '/v1/client/sign_ins' && method === 'POST') {
    if (state.oauthStartFailure) {
      return jsonResponse({ errors: [{ code: 'oauth_unavailable', message: 'Unavailable', long_message: 'Unavailable' }] }, 500, false);
    }
    const strategy = parseBodyParams(request.body).strategy || 'oauth_github';
    const attempt = {
      object: 'sign_in_attempt', id: 'sia_e2e_1', status: 'needs_first_factor',
      supported_identifiers: ['email_address'], supported_first_factors: [{ strategy }], supported_second_factors: [],
      first_factor_verification: {
        object: 'verification', status: 'unverified', strategy, attempts: 0, expire_at: state.updatedAtMs + 600_000,
        external_verification_redirect_url: 'https://clerk.exec.test/v1/oauth_authorize?state=e2e_state_1',
      },
      second_factor_verification: null, created_session_id: null, user_data: null,
    };
    return jsonResponse({ response: attempt, client: buildClientPayload(state, false, attempt) }, 200, false);
  }

  if (path.startsWith('/v1/client/sign_ins/') && method === 'GET') {
    const nonce = url.searchParams.get('rotating_token_nonce');
    if (nonce && nonce === state.expectedNonce) {
      state.signedIn = true;
      state.clientToken = state.clientToken || 'client_jwt_e2e_1';
      const completed = {
        object: 'sign_in_attempt', id: 'sia_e2e_1', status: 'complete',
        supported_identifiers: ['email_address'], supported_first_factors: [{ strategy: 'oauth_github' }], supported_second_factors: [],
        first_factor_verification: {
          object: 'verification', status: 'verified', strategy: 'oauth_github',
          external_verification_redirect_url: null, attempts: 1, expire_at: state.updatedAtMs + 600_000,
        },
        second_factor_verification: null, created_session_id: state.sessionId, user_data: null,
      };
      return jsonResponse({ response: completed, client: buildClientPayload(state, true) }, 200, true);
    }
    return jsonResponse({ errors: [{ code: 'invalid_nonce', message: 'Invalid nonce', long_message: 'Invalid nonce' }] }, 400, false);
  }

  if (/^\/v1\/client\/sessions\/[^/]+\/touch$/.test(path) && method === 'POST') {
    const params = parseBodyParams(request.body);
    if ('active_organization_id' in params) {
      const nextOrgId = params.active_organization_id || null;
      state.activeOrganizationId = nextOrgId;
      const membership = state.memberships.find((m) => m.organizationId === nextOrgId);
      state.activeOrganizationRole = membership?.role ?? (nextOrgId ? 'org:admin' : null);
    }
    return jsonResponse({ response: buildSessionPayload(state), client: buildClientPayload(state, authenticated) });
  }

  if (/^\/v1\/client\/sessions\/[^/]+\/tokens/.test(path) && method === 'POST') {
    const jwt = mintClerkSessionJwt(state);
    const tokenObj = { object: 'token', id: `tok_${state.tokenCounter}`, jwt };
    return jsonResponse({ response: tokenObj, ...tokenObj, client: buildClientPayload(state, authenticated) });
  }

  const client = buildClientPayload(state, authenticated);
  return jsonResponse({ response: client, client });
}
