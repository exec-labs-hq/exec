import { expect, expectTypeOf, test } from 'vitest';
import {
  can as facadeCan,
  MAX_INVITEES_PER_REQUEST as facadeMaxInvitees,
  MAX_WORKSPACE_NAME_LENGTH as facadeMaxWorkspaceNameLength,
} from '../../../../organization/types.js';
import type {
  BootstrapState as FacadeBootstrapState,
  CreateOrganizationResult as FacadeCreateOrganizationResult,
  InviteResponse as FacadeInviteResponse,
  InviteResult as FacadeInviteResult,
  OrganizationBootstrap as FacadeOrganizationBootstrap,
  OrganizationCapability as FacadeOrganizationCapability,
  OrganizationInvitation as FacadeOrganizationInvitation,
  OrganizationInvitationsPage as FacadeOrganizationInvitationsPage,
  OrganizationMember as FacadeOrganizationMember,
  OrganizationMembersPage as FacadeOrganizationMembersPage,
  OrganizationOperation as FacadeOrganizationOperation,
  OrganizationRole as FacadeOrganizationRole,
  OrganizationSummary as FacadeOrganizationSummary,
} from '../../../../organization/types.js';
import {
  can,
  MAX_INVITEES_PER_REQUEST,
  MAX_WORKSPACE_NAME_LENGTH,
} from '../contracts.js';
import type {
  BootstrapState,
  CreateOrganizationResult,
  InviteResponse,
  InviteResult,
  OrganizationBootstrap,
  OrganizationCapability,
  OrganizationInvitation,
  OrganizationInvitationsPage,
  OrganizationMember,
  OrganizationMembersPage,
  OrganizationOperation,
  OrganizationRole,
  OrganizationSummary,
} from '../contracts.js';

test('organization types and values remain facades for final feature contracts', () => {
  expect(facadeCan).toBe(can);
  expect(facadeMaxInvitees).toBe(MAX_INVITEES_PER_REQUEST);
  expect(facadeMaxWorkspaceNameLength).toBe(MAX_WORKSPACE_NAME_LENGTH);
  expectTypeOf<FacadeBootstrapState>().toEqualTypeOf<BootstrapState>();
  expectTypeOf<FacadeCreateOrganizationResult>().toEqualTypeOf<CreateOrganizationResult>();
  expectTypeOf<FacadeInviteResponse>().toEqualTypeOf<InviteResponse>();
  expectTypeOf<FacadeInviteResult>().toEqualTypeOf<InviteResult>();
  expectTypeOf<FacadeOrganizationBootstrap>().toEqualTypeOf<OrganizationBootstrap>();
  expectTypeOf<FacadeOrganizationCapability>().toEqualTypeOf<OrganizationCapability>();
  expectTypeOf<FacadeOrganizationInvitation>().toEqualTypeOf<OrganizationInvitation>();
  expectTypeOf<FacadeOrganizationInvitationsPage>().toEqualTypeOf<OrganizationInvitationsPage>();
  expectTypeOf<FacadeOrganizationMember>().toEqualTypeOf<OrganizationMember>();
  expectTypeOf<FacadeOrganizationMembersPage>().toEqualTypeOf<OrganizationMembersPage>();
  expectTypeOf<FacadeOrganizationOperation>().toEqualTypeOf<OrganizationOperation>();
  expectTypeOf<FacadeOrganizationRole>().toEqualTypeOf<OrganizationRole>();
  expectTypeOf<FacadeOrganizationSummary>().toEqualTypeOf<OrganizationSummary>();
});
