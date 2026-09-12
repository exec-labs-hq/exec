/**
 * General: identity, workspace administration, team loops, and appearance.
 *
 * Consolidates individual account details from Clerk, active Workspace
 * management (identity, invitations, and member permissions), team loops,
 * and device appearance into a single unified surface.
 */
import { useCallback, useEffect, useState } from 'react';
import { useUser, useClerk } from '@clerk/react';
import { Icon } from '@astryxdesign/core/Icon';

import { useThemeMode, type AppearanceMode } from '../../shared/AppTheme.js';
import { execClerkAppearance } from '../../shared/clerk-appearance.js';
import {
  ChevronDownGlyph,
  ChevronRightGlyph,
  ProfileGlyph,
  SettingsGlyph,
} from '../../shared/icons.js';
import {
  SettingsButton,
  SettingsEmpty,
  SettingsError,
  SettingsGroup,
  SettingsHeader,
  SettingsInput,
  SettingsRow,
  SettingsSegmented,
  SettingsStatus,
  type SettingsStatusTone,
} from './SettingsPrimitives.js';
import { SettingsRowSkeleton } from '../../shared/skeletons/index.js';
import { useOrganization } from '../../shared/OrganizationProvider.js';
import {
  can,
  MAX_INVITEES_PER_REQUEST,
  MAX_WORKSPACE_NAME_LENGTH,
} from '../../shared/organization-types.js';
import type {
  OrganizationInvitation,
  OrganizationMember,
  OrganizationSummary,
} from '../../shared/organization-types.js';
import {
  cloudLoopList,
  organizationInvitationRevoke,
  organizationInvitationsList,
  organizationInvite,
  organizationMemberRemove,
  organizationMemberUpdate,
  organizationMembersList,
  organizationUpdate,
} from '../../shared/ipc.js';
import { normalizeCommandError } from '../../shared/finite-call.js';
import { LoadingIndicator } from '../../shared/LoadingIndicator.js';
import type { RunStatus } from '../../shared/loop-types.js';
import { runStatusMeta } from '../loops/loop-ui.js';

const PAGE_SIZE = 25;

const APPEARANCE_OPTIONS: ReadonlyArray<{ value: AppearanceMode; label: string }> = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

const roleLabel = (role: OrganizationMember['role']): string =>
  role === 'org:admin' ? 'Admin' : 'Member';

/** A client-generated idempotency key, one per user intent. */
const newKey = (): string => crypto.randomUUID();

/**
 * Clerk's avatar, or a neutral stand-in.
 *
 * The row always carries a mark: an account with no picture would otherwise sit
 * at a different indent from every other row in the pane.
 */
function AccountAvatar({ url, name }: { url: string | undefined; name: string }): React.JSX.Element {
  if (!url) {
    return (
      <span className="flex size-7 items-center justify-center rounded-pill bg-muted text-icon-secondary" title={name}>
        <Icon icon={ProfileGlyph} size="sm" color="inherit" />
      </span>
    );
  }
  return (
    <img
      src={url}
      alt=""
      aria-hidden="true"
      className="size-7 rounded-pill border border-border object-cover"
      title={name}
    />
  );
}

function AccountGroup(): React.JSX.Element {
  const { isLoaded, isSignedIn, user } = useUser();
  const { openUserProfile, signOut } = useClerk();

  if (!isLoaded) {
    return (
      <SettingsGroup title="Account" labelledBy="general-account-heading">
        <SettingsRowSkeleton count={1} hasAvatar={true} />
      </SettingsGroup>
    );
  }

  if (!isSignedIn || !user) {
    return (
      <SettingsGroup title="Account" labelledBy="general-account-heading">
        <SettingsEmpty
          title="You are not signed in."
          description="Sign in to sync your account across the Exec windows on this device."
        />
      </SettingsGroup>
    );
  }

  const email = user.primaryEmailAddress?.emailAddress ?? null;
  const verified = user.primaryEmailAddress?.verification?.status === 'verified';
  const name = user.fullName ?? user.username ?? email ?? 'Your account';

  return (
    <SettingsGroup title="Account" labelledBy="general-account-heading">
      <SettingsRow
        title={name}
        description={email ?? 'No email address on this account.'}
        leading={<AccountAvatar url={user.imageUrl} name={name} />}
        control={(
          <>
            {email && (
              <SettingsStatus
                label={verified ? 'Verified' : 'Unverified'}
                tone={verified ? 'success' : 'attention'}
              />
            )}
            <SettingsButton label="Manage account" onClick={() => openUserProfile(execClerkAppearance())} />
          </>
        )}
      />
      <SettingsRow
        title="This device"
        description="Signing out closes your account here. Your local Projects and conversations stay on this device."
        control={<SettingsButton label="Sign out" variant="danger" onClick={() => void signOut()} />}
      />
    </SettingsGroup>
  );
}

/** Workspace name and identity. */
export function GeneralSection({ organization }: { organization: OrganizationSummary }): React.JSX.Element {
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
        <p role="status" aria-live="polite" className="px-3.5 py-2.5 type-caption text-muted-foreground">{notice}</p>
      )}
      {error && <div className="px-3.5 py-2.5"><SettingsError message={error} /></div>}
    </SettingsGroup>
  );
}

/** Invitation entry and pending invitations. Admin-only mutation controls. */
export function InvitationsSection({ organization }: { organization: OrganizationSummary }): React.JSX.Element {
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
            <p role="status" aria-live="polite" className="px-3.5 py-2.5 type-caption text-muted-foreground">{notice}</p>
          )}
          {inviteError && <div className="px-3.5 py-2.5"><SettingsError message={inviteError} /></div>}
        </SettingsGroup>
      )}
      <SettingsGroup title="Pending invitations" labelledBy="workspace-invitations-heading">
        {invitations.length === 0 && loading && (
          <SettingsRowSkeleton count={2} hasAvatar={false} />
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
          <div className="px-3.5 py-3">
            <SettingsButton label="Show more" busy={loading} busyLabel="Loading..." onClick={() => { void load(cursor); }} />
          </div>
        )}
        {loadError && <div className="px-3.5 py-2.5"><SettingsError message={loadError} /></div>}
      </SettingsGroup>
    </>
  );
}

/** The member directory. Members read it; only admins see management actions. */
export function MembersSection({ organization }: { organization: OrganizationSummary }): React.JSX.Element {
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
      setError(normalizeCommandError(reason).message);
    } finally {
      setPendingUser(null);
    }
  }, [load, organization.id]);

  const remove = useCallback(async (member: OrganizationMember) => {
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
        <SettingsRowSkeleton count={3} hasAvatar={true} />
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
        <div className="px-3.5 py-3">
          <SettingsButton
            label="Show more"
            busy={loading}
            busyLabel="Loading..."
            onClick={() => { void load(cursor); }}
          />
        </div>
      )}
      {error && <div className="px-3.5 py-2.5"><SettingsError message={error} /></div>}
    </SettingsGroup>
  );
}

interface TeamRun {
  id: string;
  loopId: string;
  triggerKind: 'goal_initial' | 'schedule' | 'run_now';
  status: RunStatus;
  reasonCode?: string | null;
  projectedAt: string;
}

interface TeamLoopItem {
  id: string;
  name: string;
  objective: string;
  type: 'goal' | 'scheduled';
  state: 'enabled' | 'paused';
  ownerUserId: string;
  projectName: string;
  maxRunSeconds: number;
  latestRun?: TeamRun | null;
}

function formatLastHeard(iso: string | null | undefined): string {
  if (!iso) return 'No runs yet';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return 'No runs yet';
  const at = new Date(ms);
  const now = new Date();
  const time = at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const startOfDay = (d: Date): number => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((startOfDay(now) - startOfDay(at)) / 86_400_000);
  if (diffDays === 0) return `Last heard today, ${time}`;
  if (diffDays === 1) return `Last heard yesterday, ${time}`;
  const date = at.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return `Last heard ${date}, ${time}`;
}

function loopStatusTone(status: RunStatus): SettingsStatusTone {
  const meta = runStatusMeta(status);
  switch (meta.variant) {
    case 'success': return 'success';
    case 'accent':
    case 'warning': return 'attention';
    case 'error': return 'danger';
    default: return 'neutral';
  }
}

/** Loops running across teammates' computers in this workspace. */
export function TeamLoopsSection({ organizationId }: { organizationId: string }): React.JSX.Element {
  const [loops, setLoops] = useState<TeamLoopItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const page = (await cloudLoopList(organizationId)) as { loops?: TeamLoopItem[] };
      setLoops(page.loops ?? []);
    } catch {
      setFailed(true);
    }
  }, [organizationId]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <SettingsGroup
      title="Team loops"
      note="Runs on teammates' computers"
      labelledBy="workspace-loops-heading"
    >
      {failed && (
        <div className="px-3.5 py-3">
          <SettingsError message="Could not load your team's Loops." />
          <div className="mt-2">
            <SettingsButton label="Try again" variant="secondary" onClick={() => void load()} />
          </div>
        </div>
      )}
      {!failed && loops === null && (
        <SettingsRowSkeleton count={2} hasAvatar={false} />
      )}
      {!failed && loops !== null && loops.length === 0 && (
        <SettingsEmpty
          title="No Loops from your team yet."
          description="Loops run by teammates appear here once their computer has published them."
        />
      )}
      {!failed && loops !== null && loops.map((loop) => {
        const isExpanded = expandedId === loop.id;
        const statusMeta = loop.latestRun ? runStatusMeta(loop.latestRun.status) : null;
        return (
          <SettingsRow
            key={loop.id}
            title={loop.name}
            description={`${loop.projectName} · ${loop.latestRun ? formatLastHeard(loop.latestRun.projectedAt) : 'No runs yet'}`}
            control={(
              <>
                {statusMeta && (
                  <SettingsStatus
                    label={statusMeta.label}
                    tone={loopStatusTone(loop.latestRun!.status)}
                  />
                )}
                <SettingsButton
                  label={isExpanded ? 'Hide' : 'Details'}
                  variant="quiet"
                  icon={isExpanded ? ChevronDownGlyph : ChevronRightGlyph}
                  onClick={() => setExpandedId(isExpanded ? null : loop.id)}
                />
              </>
            )}
          >
            {isExpanded && (
              <div className="rounded-sm border border-border/70 bg-card/40 p-3 space-y-2 text-[12px]">
                <p className="whitespace-pre-wrap text-foreground">{loop.objective}</p>
                <div className="pt-2 border-t border-border/40 text-[11px] text-muted-foreground flex flex-wrap gap-x-4 gap-y-1">
                  <span>Trigger: {loop.type === 'scheduled' ? 'Schedule' : 'Goal'}</span>
                  <span>Reports: .exec/loops</span>
                  <span>Read only (runs on a teammate's computer)</span>
                </div>
              </div>
            )}
          </SettingsRow>
        );
      })}
    </SettingsGroup>
  );
}

function AppearanceGroup(): React.JSX.Element {
  const { mode, setMode } = useThemeMode();

  return (
    <SettingsGroup title="Appearance" labelledBy="general-appearance-heading">
      <SettingsRow
        title="Theme"
        description="Applies to every Exec window on this device."
        control={(
          <SettingsSegmented
            value={mode}
            options={APPEARANCE_OPTIONS}
            onChange={setMode}
            ariaLabel="Theme"
          />
        )}
      />
    </SettingsGroup>
  );
}

export function GeneralSettingsPage(): React.JSX.Element {
  const { active } = useOrganization();

  return (
    <>
      <SettingsHeader
        id="settings-section-heading"
        title="General"
        description="Your account, team workspace, and appearance."
        icon={SettingsGlyph}
        actions={active ? (
          <SettingsStatus label={roleLabel(active.current_role)} tone="neutral" />
        ) : undefined}
      />

      <AccountGroup />

      {active ? (
        <>
          <GeneralSection organization={active} />
          {can(active, 'invitations.read') && <InvitationsSection organization={active} />}
          <MembersSection organization={active} />
          <TeamLoopsSection organizationId={active.id} />
        </>
      ) : (
        <SettingsGroup title="Workspace" labelledBy="workspace-general-heading">
          <SettingsRowSkeleton count={2} hasAvatar={false} />
        </SettingsGroup>
      )}

      <AppearanceGroup />
    </>
  );
}
