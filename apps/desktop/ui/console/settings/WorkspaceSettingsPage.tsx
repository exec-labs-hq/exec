/**
 * Workspace settings: identity, members, invitations, and team loops.
 *
 * Dedicated surface for team administration under the active Workspace.
 */
import { TeamGlyph } from '../../shared/icons.js';
import { useOrganization } from '../../shared/OrganizationProvider.js';
import { can } from '../../shared/organization-types.js';
import type { OrganizationMember } from '../../shared/organization-types.js';
import {
  SettingsEmpty,
  SettingsGroup,
  SettingsHeader,
  SettingsStatus,
} from './SettingsPrimitives.js';
import {
  GeneralSection,
  InvitationsSection,
  MembersSection,
  TeamLoopsSection,
} from './GeneralSettingsPage.js';
import { LoadingIndicator } from '../../shared/LoadingIndicator.js';

const roleLabel = (role: OrganizationMember['role']): string =>
  role === 'org:admin' ? 'Admin' : 'Member';

export function WorkspaceSettingsPage(): React.JSX.Element {
  const { active } = useOrganization();

  if (!active) {
    return (
      <>
        <SettingsHeader
          id="settings-section-heading"
          icon={TeamGlyph}
          title="Team"
          description="Loading workspace details."
        />
        <SettingsGroup>
          <SettingsEmpty
            title="Loading your workspace..."
            description="Workspace details appear once your account information loads."
          />
        </SettingsGroup>
      </>
    );
  }

  const isAdmin = can(active, 'members.manage');
  return (
    <>
      <SettingsHeader
        id="settings-section-heading"
        icon={TeamGlyph}
        title={active.name}
        description={isAdmin
          ? 'Manage workspace access, teammates, and team loops.'
          : 'View your workspace, teammates, and team loops.'}
        actions={<SettingsStatus label={roleLabel(active.current_role)} tone="neutral" />}
      />
      <GeneralSection organization={active} />
      {can(active, 'invitations.read') && <InvitationsSection organization={active} />}
      <MembersSection organization={active} />
      <TeamLoopsSection organizationId={active.id} />
    </>
  );
}

export {
  GeneralSection,
  InvitationsSection,
  MembersSection,
  TeamLoopsSection,
  LoadingIndicator,
};
