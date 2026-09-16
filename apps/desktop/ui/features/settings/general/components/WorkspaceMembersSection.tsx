import { useCallback, useEffect, useState } from 'react';
import { useUser } from '@clerk/react';

import { normalizeCommandError } from '../../../../platform/tauri/client.js';
import { SettingsButton, SettingsEmpty, SettingsError, SettingsGroup, SettingsRow, SettingsStatus } from '../../primitives/public.js';
import { SettingsRowSkeleton } from '../../../../components/skeletons/index.js';
import {
  can,
  organizationMemberRemove,
  organizationMemberUpdate,
  organizationMembersList,
  type OrganizationMember,
  type OrganizationSummary,
} from '../../../organizations/public.js';
import { newOrganizationMutationKey, PAGE_SIZE, roleLabel } from '../model/organization.js';

/** The member directory. Members read it; only admins see management actions. */
export function WorkspaceMembersSection({ organization }: { organization: OrganizationSummary }): React.JSX.Element {
  const { user } = useUser();
  const [members, setMembers] = useState<OrganizationMember[]>([]);
  const [cursor, setCursor] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pendingUser, setPendingUser] = useState<string | null>(null);
  const canManage = can(organization, 'members.manage');

  const load = useCallback(async (nextCursor?: string) => {
    setLoading(true);
    setError(null);
    try {
      const page = await organizationMembersList(organization.id, nextCursor, PAGE_SIZE);
      setMembers((current) => (nextCursor ? [...current, ...page.members] : page.members));
      setCursor(page.next_cursor);
    } catch (reason) {
      setError(normalizeCommandError(reason).message);
    } finally {
      setLoading(false);
    }
  }, [organization.id]);
  useEffect(() => { void load(); }, [load]);

  const changeRole = useCallback(async (member: OrganizationMember) => {
    const next = member.role === 'org:admin' ? 'org:member' : 'org:admin';
    setPendingUser(member.user_id);
    setError(null);
    try {
      await organizationMemberUpdate(organization.id, member.user_id, next, newOrganizationMutationKey());
      await load();
    } catch (reason) {
      setError(normalizeCommandError(reason).message);
    } finally {
      setPendingUser(null);
    }
  }, [load, organization.id]);
  const remove = useCallback(async (member: OrganizationMember) => {
    const confirmed = window.confirm(`Remove ${member.display_name || member.email} from ${organization.name}?`);
    if (!confirmed) return;
    setPendingUser(member.user_id);
    setError(null);
    try {
      await organizationMemberRemove(organization.id, member.user_id, newOrganizationMutationKey());
      await load();
    } catch (reason) {
      setError(normalizeCommandError(reason).message);
    } finally {
      setPendingUser(null);
    }
  }, [load, organization.id, organization.name]);

  return (
    <SettingsGroup title="Members" labelledBy="workspace-members-heading">
      {members.length === 0 && loading && <SettingsRowSkeleton count={3} hasAvatar={true} />}
      {members.length === 0 && !loading && <SettingsEmpty title="No members yet." description="Invite people to give them access to this workspace." />}
      {members.map((member) => {
        const isCurrentUser = member.user_id === user?.id;
        const accountEmail = user?.primaryEmailAddress?.emailAddress ?? null;
        const accountName = user?.fullName ?? user?.username ?? accountEmail;
        const displayName = member.display_name || (isCurrentUser ? accountName : null) || member.email || 'Member';
        const email = member.email || (isCurrentUser ? accountEmail : null);
        return (
          <SettingsRow
            key={member.user_id}
            title={`${displayName}${isCurrentUser ? ' (you)' : ''}`}
            description={email && email !== displayName ? email : null}
            control={(
              <>
                <SettingsStatus label={roleLabel(member.role)} tone="neutral" />
                {canManage && !isCurrentUser && <>
                  <SettingsButton label={member.role === 'org:admin' ? 'Make member' : 'Make admin'} busy={pendingUser === member.user_id} busyLabel="Saving..." onClick={() => { void changeRole(member); }} />
                  <SettingsButton label="Remove" variant="danger" busy={pendingUser === member.user_id} busyLabel="Removing..." onClick={() => { void remove(member); }} />
                </>}
              </>
            )}
          />
        );
      })}
      {cursor && <div className="px-3.5 py-3"><SettingsButton label="Show more" busy={loading} busyLabel="Loading..." onClick={() => { void load(cursor); }} /></div>}
      {error && <div className="px-3.5 py-2.5"><SettingsError message={error} /></div>}
    </SettingsGroup>
  );
}
