/** UI-safe contracts for cloud organizations. */
export type OrganizationRole = 'org:admin' | 'org:member';

/** Server-resolved capabilities. The UI never derives them from a role. */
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
  verification_status: 'unverified' | 'domain_verified';
  archived: boolean;
  current_role: OrganizationRole;
  capabilities: OrganizationCapability[];
}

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

export interface InviteResult {
  email: string;
  status: 'sent' | 'failed';
  code?: string;
}

export interface InviteResponse {
  results: InviteResult[];
  operation: OrganizationOperation;
}

/** True only when the server has granted the requested capability. */
export function can(
  organization: OrganizationSummary | null | undefined,
  capability: OrganizationCapability,
): boolean {
  return organization?.capabilities.includes(capability) ?? false;
}

export const MAX_INVITEES_PER_REQUEST = 10;
export const MAX_WORKSPACE_NAME_LENGTH = 100;
