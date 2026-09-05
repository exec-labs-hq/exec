/**
 * Workspace settings: identity, members, and invitations.
 *
 * Capability-driven, not role-driven. Every control below is mounted only when
 * the server-resolved capability is present, and the API independently enforces
 * the same rule, so a stale capability can hide a control but never grant one.
 *
 * Members and invitations are dense rows built from the shared settings
 * primitives. They are never repeated cards.
 */
import { useCallback, useEffect, useState } from 'react';
import { useUser } from '@clerk/react';

import {
  SettingsButton,
  SettingsEmpty,
  SettingsError,
  SettingsGroup,
  SettingsHeader,
  SettingsInput,
  SettingsRow,
  SettingsStatus,
} from './SettingsPrimitives.js';
import {
  organizationInvitationRevoke,
  organizationInvitationsList,
  organizationInvite,
  organizationMemberRemove,
  organizationMemberUpdate,
  organizationMembersList,
  organizationUpdate,
} from '../../shared/ipc.js';
import { normalizeCommandError } from '../../shared/finite-call.js';
import { useOrganization } from '../../shared/OrganizationProvider.js';
import { can, MAX_INVITEES_PER_REQUEST, MAX_WORKSPACE_NAME_LENGTH } from '../../shared/organization-types.js';
import type {
  OrganizationInvitation,
  OrganizationMember,
  OrganizationSummary,
} from '../../shared/organization-types.js';
import { TeamGlyph } from '../../shared/icons.js';
import { LoadingIndicator } from '../../shared/LoadingIndicator.js';

const PAGE_SIZE = 25;

const roleLabel = (role: OrganizationMember['role']): string =>
  role === 'org:admin' ? 'Admin' : 'Member';

/** A client-generated idempotency key, one per user intent. */
const newKey = (): string => crypto.randomUUID();

/** Workspace name and identity. */
function GeneralSection({ organization }: { organization: OrganizationSummary }): React.JSX.Element {
  const { refresh } = useOrganization();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(organization.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => { setName(organization.name); }, [organization.name]);

  const canUpdate = can(organization, 'organization.update');
  const trimmed = name.trim();
  const valid = trimmed.length > 0 && trimmed.length <= MAX_WORKSPACE_NAME_LENGTH;

  const save = useCallback(async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await organizationUpdate(organization.id, trimmed, newKey());
      if (result.operation.status === 'reconciling') {
        // The provider outcome is unknown. Saying "saved" would be a lie, and
        // offering a retry could apply the rename twice.
        setNotice('Finishing workspace update...');
      }
      await refresh();
      setEditing(false);
    } catch (reason) {
      setError(normalizeCommandError(reason).message);
    } finally {
      setBusy(false);
    }
  }, [organization.id, refresh, trimmed]);

  return (
    <SettingsGroup title="Workspace" labelledBy="workspace-general-heading">
      <SettingsRow
        title="Name"
        description={editing ? null : organization.name}
        control={canUpdate && !editing
          ? <SettingsButton label="Edit" onClick={() => setEditing(true)} />
          : undefined}
      >
        {editing && (
          <div className="flex items-center gap-2">
            <SettingsInput
              id="workspace-name"
              value={name}
              onChange={setName}
              ariaLabel="Workspace name"
            />
            <SettingsButton
              label="Save"
              variant="primary"
              busy={busy}
              busyLabel="Saving..."
              disabled={!valid}
              onClick={() => { void save(); }}
            />
            <SettingsButton
              label="Cancel"
              variant="quiet"
              onClick={() => { setEditing(false); setName(organization.name); setError(null); }}
            />
          </div>
        )}
      </SettingsRow>
      <SettingsRow
        title="Company verification"
        description="Only a verified domain marks this as an official company workspace."
        control={(
          <SettingsStatus
            label={organization.verification_status === 'domain_verified' ? 'Verified company domain' : 'Not verified'}
            tone={organization.verification_status === 'domain_verified' ? 'success' : 'neutral'}
          />
        )}
      />
      {notice && (
        <p role="status" aria-live="polite" className="mt-3 type-caption text-muted-foreground">{notice}</p>
      )}
      {error && <SettingsError message={error} />}
    </SettingsGroup>
  );
}

/** The member directory. Members read it; only admins see management actions. */
function MembersSection({ organization }: { organization: OrganizationSummary }): React.JSX.Element {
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
      await organizationMemberUpdate(organization.id, member.user_id, next, newKey());
      await load();
    } catch (reason) {
      // The server owns invariants such as "a workspace needs at least one
      // admin", and its reviewed copy is shown verbatim.
      setError(normalizeCommandError(reason).message);
    } finally {
      setPendingUser(null);
    }
  }, [load, organization.id]);

  const remove = useCallback(async (member: OrganizationMember) => {
    // Destructive membership changes name the affected person explicitly.
    const confirmed = window.confirm(
      `Remove ${member.display_name || member.email} from ${organization.name}?`,
    );
    if (!confirmed) return;
    setPendingUser(member.user_id);
    setError(null);
    try {
      await organizationMemberRemove(organization.id, member.user_id, newKey());
      await load();
    } catch (reason) {
      setError(normalizeCommandError(reason).message);
    } finally {
      setPendingUser(null);
    }
  }, [load, organization.id, organization.name]);

  return (
    <SettingsGroup title="Members" labelledBy="workspace-members-heading">
      {members.length === 0 && loading && (
        <div className="py-3">
          <LoadingIndicator label="Loading members" className="type-caption text-muted-foreground" />
        </div>
      )}
      {members.length === 0 && !loading && (
        <SettingsEmpty
          title="No members yet."
          description="Invite people to give them access to this workspace."
        />
      )}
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
                {canManage && !isCurrentUser && (
                  <>
                    <SettingsButton
                      label={member.role === 'org:admin' ? 'Make member' : 'Make admin'}
                      busy={pendingUser === member.user_id}
                      busyLabel="Saving..."
                      onClick={() => { void changeRole(member); }}
                    />
                    <SettingsButton
                      label="Remove"
                      variant="danger"
                      busy={pendingUser === member.user_id}
                      busyLabel="Removing..."
                      onClick={() => { void remove(member); }}
                    />
                  </>
                )}
              </>
            )}
          />
        );
      })}
      {cursor && (
        <div className="py-3">
          <SettingsButton
            label="Show more"
            busy={loading}
            busyLabel="Loading..."
            onClick={() => { void load(cursor); }}
          />
        </div>
      )}
      {error && <SettingsError message={error} />}
    </SettingsGroup>
  );
}

/** Invitation entry and pending invitations. Admin-only mutation controls. */
function InvitationsSection({ organization }: { organization: OrganizationSummary }): React.JSX.Element {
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

  const parsed = emails
    .split(/[\s,;]+/)
    .map((value) => value.trim())
    .filter(Boolean);
  const validCount = parsed.length > 0 && parsed.length <= MAX_INVITEES_PER_REQUEST;

  const invite = useCallback(async () => {
    setInviting(true);
    setInviteError(null);
    setNotice(null);
    try {
      const response = await organizationInvite(organization.id, parsed, 'org:member', newKey());
      // Per-address results: one duplicate must not hide the successes.
      const failed = response.results.filter((result) => result.status === 'failed');
      const sent = response.results.length - failed.length;
      if (sent > 0) setNotice('Invitations sent');
      if (failed.length > 0) {
        setInviteError(`Couldn't invite ${failed.map((result) => result.email).join(', ')}.`);
      }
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
      await organizationInvitationRevoke(organization.id, invitation.id, newKey());
      await load();
    } catch (reason) {
      setLoadError(normalizeCommandError(reason).message);
    }
  }, [load, organization.id]);

  return (
    <>
      {canInvite && (
        <SettingsGroup title="Invite team members" labelledBy="workspace-invite-heading">
          <SettingsRow
            title="Email addresses"
            description={`Up to ${MAX_INVITEES_PER_REQUEST}, separated by commas.`}
          >
            <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
              <SettingsInput
                id="workspace-invite-emails"
                value={emails}
                onChange={setEmails}
                placeholder="person@example.com"
                ariaLabel="Email addresses to invite"
              />
              <SettingsButton
                label="Invite"
                variant="primary"
                disabled={!validCount}
                busy={inviting}
                busyLabel="Sending..."
                onClick={() => { void invite(); }}
              />
            </div>
          </SettingsRow>
          {notice && (
            <p role="status" aria-live="polite" className="mt-3 type-caption text-muted-foreground">{notice}</p>
          )}
          {inviteError && <SettingsError message={inviteError} />}
        </SettingsGroup>
      )}
      <SettingsGroup title="Pending invitations" labelledBy="workspace-invitations-heading">
        {invitations.length === 0 && loading && (
          <div className="py-3">
            <LoadingIndicator label="Loading invitations" className="type-caption text-muted-foreground" />
          </div>
        )}
        {invitations.length === 0 && !loading && (
          <SettingsEmpty
            title="No pending invitations"
            description="People you invite appear here until they accept."
          />
        )}
        {invitations.map((invitation) => (
          <SettingsRow
            key={invitation.id}
            title={invitation.email}
            description={roleLabel(invitation.role)}
            control={(
              <>
                <SettingsStatus label="Pending" tone="attention" />
                <SettingsButton label="Revoke" variant="quiet" onClick={() => { void revoke(invitation); }} />
              </>
            )}
          />
        ))}
        {cursor && (
          <div className="py-3">
            <SettingsButton label="Show more" busy={loading} busyLabel="Loading..." onClick={() => { void load(cursor); }} />
          </div>
        )}
        {loadError && <SettingsError message={loadError} />}
      </SettingsGroup>
    </>
  );
}

/** The Workspace settings section. */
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
          <div className="py-3">
            <LoadingIndicator
              label="Loading your workspace"
              className="type-caption text-muted-foreground"
            />
          </div>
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
          ? 'Manage workspace access and teammates.'
          : 'View your workspace and teammates.'}
        actions={<SettingsStatus label={roleLabel(active.current_role)} tone="neutral" />}
      />
      <GeneralSection organization={active} />
      {can(active, 'invitations.read') && <InvitationsSection organization={active} />}
      <MembersSection organization={active} />
    </>
  );
}
