import { useCallback, useEffect, useState } from 'react';

import { normalizeCommandError } from '../../../../platform/tauri/client.js';
import { SettingsButton, SettingsEmpty, SettingsError, SettingsGroup, SettingsInput, SettingsRow, SettingsStatus } from '../../primitives/public.js';
import { SettingsRowSkeleton } from '../../../../components/skeletons/index.js';
import {
  can,
  MAX_INVITEES_PER_REQUEST,
  organizationInvitationRevoke,
  organizationInvitationsList,
  organizationInvite,
  type OrganizationInvitation,
  type OrganizationSummary,
} from '../../../organizations/public.js';
import { newOrganizationMutationKey, PAGE_SIZE, roleLabel } from '../model/organization.js';

/** Invitation entry and pending invitations. Admin-only mutation controls. */
export function WorkspaceInvitationsSection({ organization }: { organization: OrganizationSummary }): React.JSX.Element {
  const [invitations, setInvitations] = useState<OrganizationInvitation[]>([]);
  const [cursor, setCursor] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [emails, setEmails] = useState('');
  const [inviting, setInviting] = useState(false);
  const canInvite = can(organization, 'members.invite');

  const load = useCallback(async (nextCursor?: string) => {
    setLoading(true);
    setLoadError(null);
    try {
      const page = await organizationInvitationsList(organization.id, 'pending', nextCursor, PAGE_SIZE);
      setInvitations((current) => (nextCursor ? [...current, ...page.invitations] : page.invitations));
      setCursor(page.next_cursor);
    } catch (reason) {
      setLoadError(normalizeCommandError(reason).message);
    } finally {
      setLoading(false);
    }
  }, [organization.id]);
  useEffect(() => { void load(); }, [load]);

  const parsed = emails.split(/[\s,;]+/).map((value) => value.trim()).filter(Boolean);
  const validCount = parsed.length > 0 && parsed.length <= MAX_INVITEES_PER_REQUEST;
  const invite = useCallback(async () => {
    setInviting(true);
    setInviteError(null);
    setNotice(null);
    try {
      const response = await organizationInvite(organization.id, parsed, 'org:member', newOrganizationMutationKey());
      const failed = response.results.filter((result) => result.status === 'failed');
      const sent = response.results.length - failed.length;
      if (sent > 0) setNotice('Invitations sent');
      if (failed.length > 0) setInviteError(`Couldn't invite ${failed.map((result) => result.email).join(', ')}.`);
      if (failed.length === 0) setEmails('');
      await load();
    } catch (reason) {
      setInviteError(normalizeCommandError(reason).message);
    } finally {
      setInviting(false);
    }
  }, [load, organization.id, parsed]);
  const revoke = useCallback(async (invitation: OrganizationInvitation) => {
    setLoadError(null);
    try {
      await organizationInvitationRevoke(organization.id, invitation.id, newOrganizationMutationKey());
      await load();
    } catch (reason) {
      setLoadError(normalizeCommandError(reason).message);
    }
  }, [load, organization.id]);

  return (
    <>
      {canInvite && (
        <SettingsGroup title="Invite team members" labelledBy="workspace-invite-heading">
          <SettingsRow title="Email addresses" description={`Up to ${MAX_INVITEES_PER_REQUEST}, separated by commas.`}>
            <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
              <SettingsInput id="workspace-invite-emails" value={emails} onChange={setEmails} placeholder="person@example.com" ariaLabel="Email addresses to invite" />
              <SettingsButton label="Invite" variant="primary" disabled={!validCount} busy={inviting} busyLabel="Sending..." onClick={() => { void invite(); }} />
            </div>
          </SettingsRow>
          {notice && <p role="status" aria-live="polite" className="px-3.5 py-2.5 type-caption text-muted-foreground">{notice}</p>}
          {inviteError && <div className="px-3.5 py-2.5"><SettingsError message={inviteError} /></div>}
        </SettingsGroup>
      )}
      <SettingsGroup title="Pending invitations" labelledBy="workspace-invitations-heading">
        {invitations.length === 0 && loading && <SettingsRowSkeleton count={2} hasAvatar={false} />}
        {invitations.length === 0 && !loading && <SettingsEmpty title="No pending invitations" description="People you invite appear here until they accept." />}
        {invitations.map((invitation) => (
          <SettingsRow
            key={invitation.id}
            title={invitation.email}
            description={roleLabel(invitation.role)}
            control={<><SettingsStatus label="Pending" tone="attention" /><SettingsButton label="Revoke" variant="quiet" onClick={() => { void revoke(invitation); }} /></>}
          />
        ))}
        {cursor && <div className="px-3.5 py-3"><SettingsButton label="Show more" busy={loading} busyLabel="Loading..." onClick={() => { void load(cursor); }} /></div>}
        {loadError && <div className="px-3.5 py-2.5"><SettingsError message={loadError} /></div>}
      </SettingsGroup>
    </>
  );
}
