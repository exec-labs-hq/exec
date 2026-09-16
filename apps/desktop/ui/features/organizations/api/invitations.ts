import type {
  InviteResponse,
  OrganizationInvitation,
  OrganizationInvitationsPage,
  OrganizationOperation,
  OrganizationRole,
} from '../model/contracts.js';
import type { ServiceError } from '../../../platform/tauri/operations.js';
import { invokeFinite } from '../../../platform/tauri/client.js';
import { isBrowserPreview } from '../../../platform/tauri/runtime.js';

const cloudUnavailable = (): Promise<never> =>
  Promise.reject({
    code: 'cloud_unavailable',
    message: "Couldn't load your workspace. Try again.",
    retryable: true,
    suggestedAction: { kind: 'retry', label: 'Try again' },
  } satisfies ServiceError);

export const organizationInvitationsList = (
  organizationId: string,
  status?: OrganizationInvitation['status'],
  cursor?: string,
  limit?: number,
): Promise<OrganizationInvitationsPage> =>
  isBrowserPreview ? cloudUnavailable() : invokeFinite('organization_invitations_list', {
    organization_id: organizationId, status: status ?? null, cursor: cursor ?? null, limit: limit ?? null,
  });

export const organizationInvite = (
  organizationId: string,
  emails: string[],
  role: OrganizationRole,
  idempotencyKey: string,
): Promise<InviteResponse> =>
  isBrowserPreview ? cloudUnavailable() : invokeFinite('organization_invite', {
    organization_id: organizationId, emails, role, idempotency_key: idempotencyKey,
  });

export const organizationInvitationRevoke = (
  organizationId: string,
  invitationId: string,
  idempotencyKey: string,
): Promise<{ operation: OrganizationOperation }> =>
  isBrowserPreview ? cloudUnavailable() : invokeFinite('organization_invitation_revoke', {
    organization_id: organizationId, invitation_id: invitationId, idempotency_key: idempotencyKey,
  });
