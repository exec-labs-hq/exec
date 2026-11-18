import type { ClerkFapiRequest } from '../../ui/platform/tauri/auth.js';
import type { ServiceError } from '../../ui/platform/tauri/operations.js';
import { handleClerkFapiRequest } from '../fixtures/clerk-fapi.js';
import { isAllowedClerkLogout } from '../fixtures/clerk-logout-route.js';
import type { HostAuthState } from '../fixtures/seed-state.js';
import type { PlaywrightTauriHost } from './tauri-host.js';

const ADMIN_CAPS = [
  'organization.read', 'organization.update', 'organization.archive',
  'members.read', 'members.invite', 'members.manage',
  'invitations.read', 'invitations.manage', 'domains.manage',
  'usage.read_self', 'usage.read_all',
] as const;
const MEMBER_CAPS = ['organization.read', 'members.read', 'usage.read_self'] as const;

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
export function extractActiveOrganization(token: string): { id: string | null; role: string | null } {
  const payload = token.split('.')[1];
  if (!payload) throw storageError('invalid_session');
  let claims: Record<string, any>;
  try { claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); }
  catch { throw storageError('invalid_session'); }
  const rawId = (claims.o?.id ?? claims.org_id ?? null) as string | null;
  const rawRole = (claims.o?.rol ?? claims.org_role ?? null) as string | null;
  let id: string | null = null;
  if (rawId && rawId.trim() !== '') {
    const trimmed = rawId.trim();
    if (trimmed.length <= 4 || trimmed.length > 64 || !/^org_[A-Za-z0-9]+$/.test(trimmed)) {
      throw storageError('invalid_organization');
    }
    id = trimmed;
  }
  const role = !id ? null
    : rawRole === 'org:admin' || rawRole === 'admin' ? 'org:admin'
    : rawRole === 'org:member' || rawRole === 'member' ? 'org:member'
    : null;
  return { id, role };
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

export function registerAuthAndOrgHandlers(host: PlaywrightTauriHost): void {
  const { auth, organizations } = host.state;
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
    const org = extractActiveOrganization(token);
    const becameSignedIn = auth.session === null;
    const prevUserId = auth.session?.user.id ?? null;
    const prevOrgId = auth.session?.activeOrganizationId ?? null;
    const prevRole = auth.session?.activeOrganizationRole ?? null;
    const generation = (auth.session?.generation ?? 0) + 1;
    auth.session = { token, expiresAt, generation, user, activeOrganizationId: org.id, activeOrganizationRole: org.role };
    if (prevUserId !== user.id || prevOrgId !== org.id || prevRole !== org.role) auth.transitionGeneration += 1;
    if (org.id) {
      const found = organizations.memberships.find((m) => m.id === org.id);
      if (found) {
        if (org.role === 'org:admin' || org.role === 'org:member') {
          found.current_role = org.role;
          found.capabilities = [...(org.role === 'org:admin' ? ADMIN_CAPS : MEMBER_CAPS)];
        }
        organizations.activeOrganization = { ...found };
        organizations.state = 'ready';
      }
    }
    if (becameSignedIn) {
      for (const target of ['console', 'auth'].filter((label) => label !== webviewLabel)) {
        await host.emitTo(target, 'auth:session-changed', {});
      }
    } else if (prevUserId !== user.id) await host.emit('auth:session-changed', {});
    else if (prevOrgId !== org.id) await host.emit('auth:workspace-changed', {});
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
  host.registerHandler('organization_bootstrap', async () => ({
    state: organizations.state,
    active_organization: organizations.state === 'ready' ? organizations.activeOrganization : null,
    memberships: organizations.memberships,
    pending_invitations: organizations.pendingInvitations,
    suggested_name: organizations.suggestedName,
  }));
  host.registerHandler('organization_list', async () => ({ organizations: organizations.memberships }));
  host.registerHandler('organization_get', async (args) => ({
    organization: organizations.memberships.find((m) => m.id === args.organization_id) ?? organizations.activeOrganization,
  }));
  host.registerHandler('organization_create', async (args) => {
    const name = String(args.name ?? 'New Workspace').trim();
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'workspace';
    const created = {
      id: `org_${slug.replace(/-/g, '')}99`, name, slug, image_url: '',
      verification_status: 'unverified' as const, archived: false,
      current_role: 'org:admin' as const, capabilities: [...ADMIN_CAPS],
    };
    organizations.memberships.push({ ...created });
    organizations.activeOrganization = { ...created };
    organizations.state = 'ready';
    host.state.fapi.memberships.push({ organizationId: created.id, name: created.name, slug: created.slug, role: 'org:admin' });
    host.state.fapi.activeOrganizationId = created.id;
    host.state.fapi.activeOrganizationRole = 'org:admin';
    return { organization: organizations.activeOrganization, operation: { operation_id: 'op-org-create-1', status: 'succeeded' as const } };
  });
  host.registerHandler('organization_update', async (args) => {
    const name = String(args.name ?? '').trim();
    const id = args.organization_id ?? organizations.activeOrganization?.id;
    if (name) {
      for (const member of organizations.memberships) if (member.id === id) member.name = name;
      for (const member of host.state.fapi.memberships) if (member.organizationId === id) member.name = name;
      const active = organizations.activeOrganization;
      if (active && active.id === id) active.name = name;
    }
    return { organization: organizations.activeOrganization, operation: { operation_id: 'op-org-update-1', status: 'succeeded' as const } };
  });
  host.registerHandler('organization_archive', async () => {
    if (organizations.activeOrganization) organizations.activeOrganization.archived = true;
    return { organization: organizations.activeOrganization };
  });
  host.registerHandler('organization_domains_list', async () => ({ domains: organizations.domains }));
  host.registerHandler('organization_invitations_list', async () => ({ invitations: organizations.invitations, next_cursor: '' }));
  host.registerHandler('organization_invite', async (args) => {
    const emails = Array.isArray(args.emails) ? args.emails.map(String) : [];
    const role = (args.role === 'org:admin' ? 'org:admin' : 'org:member') as 'org:admin' | 'org:member';
    for (const email of emails) {
      organizations.invitations.unshift({ id: `inv_${organizations.invitations.length + 1}`, email, role, status: 'pending', created_at: host.state.nowSec, expires_at: host.state.nowSec + 86_400 });
    }
    return { results: emails.map((email) => ({ email, status: 'sent' as const })), operation: { operation_id: 'op-org-invite-1', status: 'succeeded' as const } };
  });
  host.registerHandler('organization_invitation_revoke', async (args) => {
    const inv = organizations.invitations.find((i) => i.id === args.invitation_id);
    if (inv) inv.status = 'revoked';
    return { operation: { operation_id: 'op-org-revoke-1', status: 'succeeded' as const } };
  });
  host.registerHandler('organization_members_list', async () => ({ members: organizations.members, next_cursor: '' }));
  host.registerHandler('organization_member_update', async (args) => {
    const member = organizations.members.find((m) => m.user_id === args.user_id);
    if (member && (args.role === 'org:admin' || args.role === 'org:member')) member.role = args.role;
    return { operation: { operation_id: 'op-org-member-update-1', status: 'succeeded' as const } };
  });
  host.registerHandler('organization_member_remove', async (args) => {
    organizations.members = organizations.members.filter((m) => m.user_id !== args.user_id);
    return { operation: { operation_id: 'op-org-member-remove-1', status: 'succeeded' as const } };
  });
  host.registerHandler('organization_mutation_get', async (args) => {
    const opId = String(args.operation_id ?? '');
    return organizations.mutations.get(opId) ?? { operation: { operation_id: opId, status: 'succeeded' as const }, organization: organizations.activeOrganization ?? undefined };
  });
  host.registerHandler('organization_usage_get', async () => ({ buckets: [], total_cost_usd: 0 }));
}
