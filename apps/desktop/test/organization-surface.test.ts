/**
 * Contract tests for the cloud Workspace surfaces.
 *
 * These assert the decisions that are cheap to undo by accident and expensive
 * to discover in production: the Console is gated on an active Workspace, the
 * UI renders from server-resolved capabilities rather than role strings, no
 * organization data reaches local storage, and an uncertain provider outcome is
 * never offered a resubmit.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');

const provider = read('../ui/organization/OrganizationProvider.tsx');
const gate = read('../ui/organization/OrganizationGate.tsx');
const generalPage = read('../ui/features/settings/general/GeneralSettingsPage.tsx');
const workspaceGeneral = read('../ui/features/settings/general/components/WorkspaceGeneralSection.tsx');
const workspaceInvitations = read('../ui/features/settings/general/components/WorkspaceInvitationsSection.tsx');
const workspaceMembers = read('../ui/features/settings/general/components/WorkspaceMembersSection.tsx');
const workspaceSettingsModel = read('../ui/features/settings/general/model/organization.ts');
const workspaceSettings = [
  generalPage,
  workspaceGeneral,
  workspaceInvitations,
  workspaceMembers,
  workspaceSettingsModel,
].join('\n');
const switcher = read('../ui/features/navigation/sidebar/SidebarAccountButton.tsx');
const organizationApi = read('../ui/features/organizations/api.ts');
const organizationMembersApi = read('../ui/features/organizations/api/members.ts');
const organizationInvitationsApi = read('../ui/features/organizations/api/invitations.ts');
const tauriAuth = read('../ui/platform/tauri/auth.ts');
const sessionBridge = read('../ui/app/providers/ClerkSessionBridge.tsx');
const nativeSession = read('../ui/platform/clerk/clerk-native-session.ts');
const sidebar = read('../ui/features/navigation/sidebar/SidebarHost.tsx');
const sidebarAccount = read('../ui/features/navigation/sidebar/SidebarAccountButton.tsx');
const icons = read('../ui/components/icons/catalog/navigation.ts');

test('the first workspace gate spans the Console grid and centers a compact form', () => {
  const surface = gate.slice(gate.indexOf('function GateSurface'), gate.indexOf('function GateStatus'));
  const status = gate.slice(gate.indexOf('function GateStatus'), gate.indexOf('function CreateWorkspace'));
  const create = gate.slice(gate.indexOf('function CreateWorkspace'), gate.indexOf('function ChooseWorkspace'));

  assert.match(surface, /col-span-full/);
  assert.match(surface, /items-center/);
  assert.match(surface, /justify-center/);
  assert.match(surface, /max-w-\[360px\]/);
  assert.match(surface, /text-center/);
  assert.match(surface, /className="mt-3"/, 'the wordmark and gate content use the compact 12px gap');
  assert.match(status, /text-center/);
  assert.match(create, /<Button/);
  assert.match(create, /className="w-full"/);
});

test('workspace recovery is a dedicated centered state with one full-width action', () => {
  const recovery = gate.slice(gate.indexOf('function GateRecovery'), gate.indexOf('function CreateWorkspace'));
  const errorBranch = gate.slice(gate.indexOf("case 'error':"));

  assert.match(recovery, /Workspace unavailable/);
  assert.match(recovery, /role="alert"/);
  assert.match(recovery, /text-center/);
  assert.match(recovery, /<Button/);
  assert.match(recovery, /className="mt-6 w-full"/);
  assert.match(errorBranch, /<GateRecovery/);
});

test('workspace retry stays single-flight while bootstrap is pending', () => {
  const recovery = gate.slice(gate.indexOf('function GateRecovery'), gate.indexOf('function CreateWorkspace'));
  const errorBranch = gate.slice(gate.indexOf("case 'error':"));

  assert.match(recovery, /onRetry: \(\) => Promise<void>/);
  assert.match(recovery, /clickAction=\{\(\) => onRetry\(\)\}/);
  assert.match(errorBranch, /onRetry=\{refresh\}/);
});

test('the gate renders the Console only in the ready state', () => {
  // Any other state must hold the window, or local projects would flash before
  // the person has chosen a team context.
  const readyBranch = provider.match(/case 'ready':[\s\S]*?return <>\{children\}<\/>/);
  assert.ok(
    gate.includes("case 'ready':") && gate.includes('return <>{children}</>'),
    'the ready branch must be the only one that renders children',
  );
  assert.equal(readyBranch, null, 'the provider must not render Console children itself');
  for (const state of ['required', 'choice_required', 'activating', 'reconciling', 'loading', 'error']) {
    assert.ok(gate.includes(`case '${state}':`), `the gate must handle the ${state} state`);
  }
});

test('an uncertain provider outcome is never offered a resubmit', () => {
  // A reconciling create may already have succeeded. Offering "try again" is
  // exactly how a duplicate Workspace gets created.
  const reconciling = gate.slice(gate.indexOf("case 'reconciling':"), gate.indexOf("case 'loading':"));
  assert.doesNotMatch(reconciling, /Try again/);
  assert.match(reconciling, /Finishing workspace setup/);
  // The error state, which is a definite failure, does offer recovery.
  assert.match(gate.slice(gate.indexOf("case 'error':")), /GateRecovery/);
  assert.match(gate.slice(gate.indexOf('function GateRecovery')), /Try again/);
});

test('activation publishes the new claim to native services before calling the cloud', () => {
  // setActive alone does not change the signed org_id claim, and minting a
  // token does not make Rust hold it. Calling the cloud before both have
  // happened answers under the previous Workspace, which the person sees as a
  // Workspace that cannot be found.
  const activate = provider.slice(provider.indexOf('const activate ='), provider.indexOf('const awaitReconciliation'));
  assert.match(activate, /setActive\(\{ organization: organizationId \}\)/);
  assert.match(activate, /publishActivatedSession\(/);
  assert.ok(
    activate.indexOf('setActive(') < activate.indexOf('publishActivatedSession('),
    'the native publish must follow activation',
  );
  assert.ok(
    activate.indexOf('publishActivatedSession(') < activate.indexOf('organizationBootstrap('),
    'bootstrap must run only after native services hold the new token',
  );
  // Failing to prove the claim must not fall through to a cloud call.
  assert.match(activate, /if \(!published\) \{/);
  assert.ok(
    activate.indexOf('if (!published)') < activate.indexOf('organizationBootstrap('),
    'an unproven activation must stop before the cloud call',
  );
});

test('activation asserts the minted token actually carries the new workspace', () => {
  // Assuming propagation is the race. The claim is read back from the token
  // that was published, which is the same claim the API will verify.
  assert.match(nativeSession, /clerkTokenOrganizationId\(token\)/);
  assert.match(nativeSession, /published\?\.organizationId === organizationId/);
  assert.match(nativeSession, /getToken\(options\.skipCache \? \{ skipCache: true \} : undefined\)/);
});

test('the first cloud call never races the background session bridge', () => {
  // Relying on the bridge to have published first makes a cold start a race
  // that surfaces as a spurious signed-out error.
  const refresh = provider.slice(provider.indexOf('const refresh ='), provider.indexOf('const activate ='));
  assert.match(refresh, /publishNativeSession\(/);
  assert.ok(
    refresh.indexOf('publishNativeSession(') < refresh.indexOf('organizationBootstrap('),
    'the session must be published before the first bootstrap',
  );
});

test('background and required session refreshes bypass cache and remain single-flight', () => {
  assert.match(sessionBridge, /createSingleFlightRefresh/);
  assert.match(sessionBridge, /skipCache: forceRefresh/);
  assert.match(sessionBridge, /safelySynchronize\(true\)/);
  assert.match(sessionBridge, /safelySynchronize\(false\)/);
});

test('a late response from an older selection cannot overwrite a newer one', () => {
  assert.match(provider, /generation = useRef\(0\)/);
  for (const guard of ['++generation.current', 'current !== generation.current']) {
    assert.ok(provider.includes(guard), `activation generations require ${guard}`);
  }
});

test('every mutation carries a client-generated idempotency key', () => {
  assert.match(provider, /crypto\.randomUUID\(\)/);
  assert.match(workspaceSettings, /newOrganizationMutationKey = \(\): string => crypto\.randomUUID\(\)/);
  for (const call of ['organizationUpdate', 'organizationMemberUpdate', 'organizationMemberRemove', 'organizationInvite', 'organizationInvitationRevoke']) {
    assert.match(
      workspaceSettings,
      new RegExp(`${call}\\([^)]*newOrganizationMutationKey\\(\\)`, 's'),
      `${call} must carry an idempotency key`,
    );
  }
});

test('administrative controls render from server capabilities, never from a role string', () => {
  for (const capability of ['organization.update', 'members.manage', 'members.invite', 'invitations.read']) {
    assert.ok(
      workspaceSettings.includes(`'${capability}'`),
      `workspace settings must gate on the ${capability} capability`,
    );
  }
  // A role comparison would let the renderer invent policy the server does not
  // grant, and would drift the moment a capability mapping changes.
  assert.doesNotMatch(
    workspaceSettings,
    /current_role === 'org:admin' \?\s*<Settings(Button|Input)/,
    'controls must not be gated on the role string',
  );
});

test('React reaches the cloud only through finite Tauri commands', () => {
  for (const command of [
    'organization_bootstrap', 'organization_create', 'organization_get', 'organization_update',
    'organization_archive', 'organization_mutation_get',
  ]) {
    assert.match(
      organizationApi,
      new RegExp(`invokeFinite\\('${command}'`),
      `${command} must be a finite command`,
    );
  }
  for (const command of [
    'organization_members_list', 'organization_member_update', 'organization_member_remove',
  ]) {
    assert.match(
      organizationMembersApi,
      new RegExp(`invokeFinite\\('${command}'`),
      `${command} must be a finite command`,
    );
  }
  for (const command of [
    'organization_invitations_list', 'organization_invite', 'organization_invitation_revoke',
  ]) {
    assert.match(
      organizationInvitationsApi,
      new RegExp(`invokeFinite\\('${command}'`),
      `${command} must be a finite command`,
    );
  }
  // A direct browser call to the API would bypass the bounded Rust client that
  // owns the bearer token, the deadlines, and the safe error mapping.
  for (const source of [
    provider,
    gate,
    workspaceSettings,
    switcher,
    organizationApi,
    organizationMembersApi,
    organizationInvitationsApi,
  ]) {
    assert.doesNotMatch(source, /\bfetch\(/, 'organization UI must not call the API directly');
    assert.doesNotMatch(source, /EXEC_API_BASE_URL/);
  }
});

test('the organization provider uses its feature API and typed auth client directly', () => {
  assert.match(provider, /features\/organizations\/api\.js/);
  assert.match(provider, /platform\/tauri\/auth\.js/);
  assert.doesNotMatch(provider, /shared\/ipc\.js/);
});

test('General settings uses the organization feature API directly', () => {
  assert.match(workspaceSettings, /from ['"][^'"]*organizations\/public\.js['"]/);
  // Team Loops moved out of General settings with the unified goal engine, so it must not come back here.
  assert.doesNotMatch(workspaceSettings, /loops\/public\.js/);
  assert.doesNotMatch(workspaceSettings, /shared\/ipc\.js/);
});

test('one shared publisher serializes token delivery and native derives its workspace claim', () => {
  // Two copies of the publishing policy are how background refresh and
  // Workspace activation drift apart. The renderer sends only the token; Rust
  // reads org_id from that exact bearer rather than trusting another value.
  assert.match(sessionBridge, /publishNativeSession\(/);
  assert.doesNotMatch(sessionBridge, /syncClerkSession\(/, 'the bridge must not map the payload itself');
  assert.match(provider, /publishActivatedSession\(/);
  assert.doesNotMatch(provider, /syncClerkSession\(/, 'activation must not map the payload itself');
  assert.match(nativeSession, /createNativeSessionPublisher/);
  assert.match(nativeSession, /await source\.publish\(\{\s*authEpoch,\s*token,\s*expiresAt,\s*user:/);
  assert.match(tauriAuth, /session: \{ token, expires_at: expiresAt, user, auth_epoch: authEpoch \}/);
});

test('the combined account and workspace menu is fully keyboard operable and restores focus', () => {
  for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End', 'Escape', 'Enter']) {
    assert.match(switcher, new RegExp(`case '${key}'`), `the switcher must handle ${key}`);
  }
  assert.match(switcher, /triggerRef\.current\?\.focus\(\)/);
  assert.match(switcher, /role="menu"/);
  assert.match(switcher, /role="menuitemradio"/);
  assert.match(switcher, /Settings/);
  assert.match(switcher, /Account settings/);
});

test('workspace identity and roles are readable text, never colour-only', () => {
  for (const source of [gate, switcher, workspaceSettings]) {
    assert.ok(
      /Admin/.test(source) && /Member/.test(source),
      'roles must be rendered as words',
    );
  }
});

test('the sidebar consolidates workspace identity into the footer account menu', () => {
  assert.doesNotMatch(sidebar, /OrganizationSwitcher/);
  assert.match(sidebar, /<SidebarAccountButton onOpenSettings=\{\(\) => props\.onNavigate\('settings'\)\}/g);
  assert.match(sidebarAccount, /active\?\.name/);
  assert.doesNotMatch(generalPage, /WorkspaceSettingsPage/);
});

test('General settings puts invitations before the member directory', () => {
  assert.match(icons, /export const TeamGlyph/);
  assert.ok(
    generalPage.lastIndexOf('<WorkspaceInvitationsSection organization={active} />')
      < generalPage.lastIndexOf('<WorkspaceMembersSection organization={active} />'),
    'invitation entry and pending invitations must appear before the potentially long member directory',
  );
  assert.match(workspaceSettings, /title="Invite team members"/);
  assert.match(workspaceSettings, /title="Pending invitations"/);
});

test('the current member is named from the signed-in account and cannot manage themself', () => {
  assert.match(workspaceSettings, /useUser\(\)/);
  assert.match(workspaceSettings, /member\.user_id === user\?\.id/);
  assert.match(workspaceSettings, /\(you\)/);
  assert.match(workspaceSettings, /canManage && !isCurrentUser/);
});

test('a work email suggestion never renders as a verified company claim', () => {
  // Only ownership-grade domain verification may produce the verified marker.
  assert.match(workspaceSettings, /verification_status === 'domain_verified' \? 'Verified company domain' : 'Not verified'/);
  assert.doesNotMatch(gate, /Verified/, 'setup must not display any verification claim');
});

test('workspace gate recovers on session change when in error state', () => {
  assert.match(provider, /useCoreEvent\('auth:session-changed', \(\) => \{/);
  assert.match(provider, /if \(state\.kind === 'error'\) \{\s*void refresh\(\);/);
});
