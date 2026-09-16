import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));

vi.mock('../../../platform/tauri/client.js', () => ({ invokeFinite: mocks.invokeFinite }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.resetModules();
});

const cloudUnavailable = {
  code: 'cloud_unavailable',
  message: "Couldn't load your workspace. Try again.",
  retryable: true,
  suggestedAction: { kind: 'retry', label: 'Try again' },
};

test('browser preview keeps organization member and invitation commands cloud-unavailable', async () => {
  const members = await import('../api/members.js');
  const invitations = await import('../api/invitations.js');

  await expect(members.organizationMembersList('org_1')).rejects.toEqual(cloudUnavailable);
  await expect(members.organizationMemberUpdate('org_1', 'user_1', 'org:admin', 'key_1')).rejects.toEqual(cloudUnavailable);
  await expect(members.organizationMemberRemove('org_1', 'user_1', 'key_2')).rejects.toEqual(cloudUnavailable);
  await expect(invitations.organizationInvitationsList('org_1')).rejects.toEqual(cloudUnavailable);
  await expect(invitations.organizationInvite('org_1', ['person@example.com'], 'org:member', 'key_3')).rejects.toEqual(cloudUnavailable);
  await expect(invitations.organizationInvitationRevoke('org_1', 'invite_1', 'key_4')).rejects.toEqual(cloudUnavailable);
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
});

test('native member and invitation APIs preserve command literals and nullable wire fields', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue({});
  const members = await import('../api/members.js');
  const invitations = await import('../api/invitations.js');

  await members.organizationMembersList('org_1');
  await members.organizationMembersList('org_1', 'cursor_1', 25);
  await members.organizationMemberUpdate('org_1', 'user_1', 'org:admin', 'key_1');
  await members.organizationMemberRemove('org_1', 'user_1', 'key_2');
  await invitations.organizationInvitationsList('org_1');
  await invitations.organizationInvitationsList('org_1', 'pending', 'cursor_2', 10);
  await invitations.organizationInvite('org_1', ['one@example.com', 'two@example.com'], 'org:member', 'key_3');
  await invitations.organizationInvitationRevoke('org_1', 'invite_1', 'key_4');

  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['organization_members_list', { organization_id: 'org_1', cursor: null, limit: null }],
    ['organization_members_list', { organization_id: 'org_1', cursor: 'cursor_1', limit: 25 }],
    ['organization_member_update', { organization_id: 'org_1', user_id: 'user_1', role: 'org:admin', idempotency_key: 'key_1' }],
    ['organization_member_remove', { organization_id: 'org_1', user_id: 'user_1', idempotency_key: 'key_2' }],
    ['organization_invitations_list', { organization_id: 'org_1', status: null, cursor: null, limit: null }],
    ['organization_invitations_list', { organization_id: 'org_1', status: 'pending', cursor: 'cursor_2', limit: 10 }],
    ['organization_invite', { organization_id: 'org_1', emails: ['one@example.com', 'two@example.com'], role: 'org:member', idempotency_key: 'key_3' }],
    ['organization_invitation_revoke', { organization_id: 'org_1', invitation_id: 'invite_1', idempotency_key: 'key_4' }],
  ]);
});
