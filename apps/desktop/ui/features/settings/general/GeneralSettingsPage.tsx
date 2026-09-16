import { useOrganization } from '../../../organization/OrganizationProvider.js';
import { SettingsGlyph } from '../../../components/icons/index.js';
import { SettingsGroup, SettingsHeader, SettingsStatus } from '../primitives/public.js';
import { SettingsRowSkeleton } from '../../../components/skeletons/index.js';
import { can } from '../../organizations/public.js';
import { AccountSettingsGroup } from './components/AccountSettingsGroup.js';
import { AppearanceSettingsGroup } from './components/AppearanceSettingsGroup.js';
import { TeamLoopsSection } from './components/TeamLoopsSection.js';
import { WorkspaceGeneralSection } from './components/WorkspaceGeneralSection.js';
import { WorkspaceInvitationsSection } from './components/WorkspaceInvitationsSection.js';
import { WorkspaceMembersSection } from './components/WorkspaceMembersSection.js';
import { roleLabel } from './model/organization.js';

/** General Settings page composition with each stateful group independently bounded. */
export function GeneralSettingsPage(): React.JSX.Element {
  const { active } = useOrganization();
  return (
    <>
      <SettingsHeader
        id="settings-section-heading"
        title="General"
        description="Your account, team workspace, and appearance."
        icon={SettingsGlyph}
        actions={active ? <SettingsStatus label={roleLabel(active.current_role)} tone="neutral" /> : undefined}
      />
      <AccountSettingsGroup />
      {active ? (
        <>
          <WorkspaceGeneralSection organization={active} />
          {can(active, 'invitations.read') && <WorkspaceInvitationsSection organization={active} />}
          <WorkspaceMembersSection organization={active} />
          <TeamLoopsSection organizationId={active.id} />
        </>
      ) : (
        <SettingsGroup title="Workspace" labelledBy="workspace-general-heading">
          <SettingsRowSkeleton count={2} hasAvatar={false} />
        </SettingsGroup>
      )}
      <AppearanceSettingsGroup />
    </>
  );
}
