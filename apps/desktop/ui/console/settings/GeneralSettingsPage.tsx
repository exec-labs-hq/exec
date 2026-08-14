/**
 * General: who you are signed in as and how Exec looks.
 *
 * The account block reads from Clerk, which already owns identity for this app,
 * so this surface never stores or duplicates account fields. Editing an account
 * detail hands off to Clerk's own profile UI rather than reimplementing it, and
 * the only account state Exec renders is what Clerk has already loaded.
 */
import { useUser, useClerk } from '@clerk/react';

import { useThemeMode, type AppearanceMode } from '../../shared/AppTheme.js';
import { execClerkAppearance } from '../../shared/clerk-appearance.js';
import { ProfileGlyph, SettingsGlyph } from '../../shared/icons.js';
import { Icon } from '@astryxdesign/core/Icon';
import {
  SettingsButton,
  SettingsEmpty,
  SettingsGroup,
  SettingsHeader,
  SettingsRow,
  SettingsSegmented,
  SettingsStatus,
} from './SettingsPrimitives.js';

const APPEARANCE_OPTIONS: ReadonlyArray<{ value: AppearanceMode; label: string }> = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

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
        <div className="border-b border-border py-4" aria-live="polite">
          <p className="type-hint normal-case tracking-normal text-muted-foreground">Checking your account…</p>
        </div>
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
        description="Signing out closes your account here. Your local repositories and conversations stay on this device."
        control={<SettingsButton label="Sign out" variant="danger" onClick={() => void signOut()} />}
      />
    </SettingsGroup>
  );
}

export function GeneralSettingsPage(): React.JSX.Element {
  const { mode, setMode } = useThemeMode();

  return (
    <>
      <SettingsHeader
        id="settings-section-heading"
        title="General"
        description="Your account and appearance."
        icon={SettingsGlyph}
      />

      <AccountGroup />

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
    </>
  );
}
