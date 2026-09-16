import type {
  OrganizationMembersPage,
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

export const organizationMembersList = (
  organizationId: string,
  cursor?: string,
  limit?: number,
): Promise<OrganizationMembersPage> =>
  isBrowserPreview ? cloudUnavailable() : invokeFinite('organization_members_list', {
    organization_id: organizationId, cursor: cursor ?? null, limit: limit ?? null,
  });

export const organizationMemberUpdate = (
  organizationId: string,
  userId: string,
  role: OrganizationRole,
  idempotencyKey: string,
): Promise<{ operation: OrganizationOperation }> =>
  isBrowserPreview ? cloudUnavailable() : invokeFinite('organization_member_update', {
    organization_id: organizationId, user_id: userId, role, idempotency_key: idempotencyKey,
  });

export const organizationMemberRemove = (
  organizationId: string,
  userId: string,
  idempotencyKey: string,
): Promise<{ operation: OrganizationOperation }> =>
  isBrowserPreview ? cloudUnavailable() : invokeFinite('organization_member_remove', {
    organization_id: organizationId, user_id: userId, idempotency_key: idempotencyKey,
  });
