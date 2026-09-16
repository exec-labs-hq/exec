import type { OrganizationMember } from '../../../organizations/public.js';

export const PAGE_SIZE = 25;

export const roleLabel = (role: OrganizationMember['role']): string =>
  role === 'org:admin' ? 'Admin' : 'Member';

/** A client-generated idempotency key, one per user intent. */
export const newOrganizationMutationKey = (): string => crypto.randomUUID();
