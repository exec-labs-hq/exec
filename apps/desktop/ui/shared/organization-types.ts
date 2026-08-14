/**
 * UI-safe contracts for cloud organizations.
 *
 * Terminology: the product calls this a **Workspace**; the code, API, database,
 * and Clerk call it an **organization**. The internal name is kept here so it is
 * never confused with Exec's local repository and thread workspace model.
 *
 * These types mirror exactly what the Go API returns. They deliberately carry no
 * provider metadata, no mirror versions, and no reconciliation internals: the
 * renderer must not be able to reconstruct or second-guess server policy.
 */

/** The two product roles. Custom roles are out of scope. */
export type OrganizationRole = 'org:admin' | 'org:member';

/**
 * A server-resolved capability.
 *
 * The UI renders from this list and never derives permissions from the role
 * string. The API independently enforces every request regardless of what was
 * rendered, so a stale capability can only ever hide a control, never grant one.
 */
export type OrganizationCapability =
  | 'organization.read'
  | 'organization.update'
  | 'organization.archive'
  | 'members.read'
  | 'members.invite'
  | 'members.manage'
  | 'invitations.read'
  | 'invitations.manage'
  | 'domains.manage'
  | 'usage.read_self'
  | 'usage.read_all';

export interface OrganizationSummary {
  id: string;
  name: string;
  slug: string;
  image_url: string;
  /**
   * `domain_verified` is reserved for ownership-grade domain verification. A
   * work email never produces it, so this must never be rendered as a company
   * claim on its own.
   */
  verification_status: 'unverified' | 'domain_verified';
  archived: boolean;
  current_role: OrganizationRole;
  capabilities: OrganizationCapability[];
}

/** Entry states. The normal Console renders only for `ready`. */
export type BootstrapState = 'ready' | 'organization_required' | 'organization_choice_required';

export interface OrganizationBootstrap {
  state: BootstrapState;
  active_organization?: OrganizationSummary | null;
  memberships: OrganizationSummary[];
  pending_invitations: Array<{ id: string; organization_id: string; role: OrganizationRole; created_at: number }>;
  suggested_name?: string | null;
}

export interface OrganizationMember {
  user_id: string;
  display_name: string;
  email: string;
  avatar_url: string;
  role: OrganizationRole;
  joined_at: number;
}

export interface OrganizationInvitation {
  id: string;
  email: string;
  role: OrganizationRole;
  status: 'pending' | 'accepted' | 'revoked' | 'expired';
  created_at: number;
  expires_at?: number;
}

/**
 * The durable state of one cross-system operation.
 *
 * `reconciling` is not a failure. It means the provider outcome is unknown and
 * the client must poll rather than resubmit, which is what stops a retry from
 * creating a duplicate Workspace.
 */
export interface OrganizationOperation {
  operation_id: string;
  status: 'pending' | 'succeeded' | 'failed' | 'reconciling';
  code?: string;
}

export interface CreateOrganizationResult {
  organization?: OrganizationSummary;
  operation: OrganizationOperation;
}

export interface OrganizationMembersPage {
  members: OrganizationMember[];
  next_cursor: string;
}

export interface OrganizationInvitationsPage {
  invitations: OrganizationInvitation[];
  next_cursor: string;
}

/** One per-address invitation outcome. */
export interface InviteResult {
  email: string;
  status: 'sent' | 'failed';
  code?: string;
}

export interface InviteResponse {
  results: InviteResult[];
  operation: OrganizationOperation;
}

/** True when the current member holds a server-resolved capability. */
export function can(
  organization: OrganizationSummary | null | undefined,
  capability: OrganizationCapability,
): boolean {
  return organization?.capabilities.includes(capability) ?? false;
}

/**
 * Maximum invitees per request. Mirrors the server bound so the form can stop a
 * request the API would reject anyway.
 */
export const MAX_INVITEES_PER_REQUEST = 10;

/** Maximum Workspace name length in characters, mirroring the server bound. */
export const MAX_WORKSPACE_NAME_LENGTH = 100;
