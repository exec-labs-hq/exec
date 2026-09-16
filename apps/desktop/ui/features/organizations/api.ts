import type {
  CreateOrganizationResult,
  OrganizationBootstrap,
  OrganizationOperation,
  OrganizationSummary,
} from './model/contracts.js';
import type { ServiceError } from '../../platform/tauri/operations.js';
import { invokeFinite } from '../../platform/tauri/client.js';
import { isBrowserPreview } from '../../platform/tauri/runtime.js';

const cloudUnavailable = (): Promise<never> =>
  Promise.reject({
    code: 'cloud_unavailable',
    message: "Couldn't load your workspace. Try again.",
    retryable: true,
    suggestedAction: { kind: 'retry', label: 'Try again' },
  } satisfies ServiceError);

export const organizationBootstrap = (): Promise<OrganizationBootstrap> =>
  isBrowserPreview ? cloudUnavailable() : invokeFinite('organization_bootstrap');

export const organizationCreate = (
  name: string,
  idempotencyKey: string,
): Promise<CreateOrganizationResult> =>
  isBrowserPreview ? cloudUnavailable() : invokeFinite('organization_create', { name, idempotency_key: idempotencyKey });

export const organizationGet = (organizationId: string): Promise<{ organization: OrganizationSummary }> =>
  isBrowserPreview ? cloudUnavailable() : invokeFinite('organization_get', { organization_id: organizationId });

export const organizationUpdate = (
  organizationId: string,
  name: string,
  idempotencyKey: string,
): Promise<{ organization?: OrganizationSummary; operation: OrganizationOperation }> =>
  isBrowserPreview ? cloudUnavailable() : invokeFinite('organization_update', {
    organization_id: organizationId, name, idempotency_key: idempotencyKey,
  });

export const organizationArchive = (organizationId: string): Promise<{ organization: OrganizationSummary }> =>
  isBrowserPreview ? cloudUnavailable() : invokeFinite('organization_archive', { organization_id: organizationId });

export const organizationMutationGet = (
  operationId: string,
): Promise<{ operation: OrganizationOperation; organization?: OrganizationSummary }> =>
  isBrowserPreview ? cloudUnavailable() : invokeFinite('organization_mutation_get', { operation_id: operationId });
