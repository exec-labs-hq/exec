import { useClerk, useUser } from '@clerk/react';
import { Icon } from '@astryxdesign/core/Icon';
import { useState } from 'react';

import { useClerkAccountProfile } from '../../../../platform/clerk/clerk-account-ui.js';
import { ProfileGlyph } from '../../../../components/icons/index.js';
import { showErrorToast } from '../../../../components/toast.js';
import { SettingsButton, SettingsEmpty, SettingsError, SettingsGroup, SettingsRow, SettingsStatus } from '../../primitives/public.js';
import { SettingsRowSkeleton } from '../../../../components/skeletons/index.js';
import { signOutDesktopClerk } from '../../../../platform/clerk/clerk-sign-out.js';

function AccountAvatar({ url, name }: { url: string | undefined; name: string }): React.JSX.Element {
  if (!url) {
    return (
      <span className="flex size-7 items-center justify-center rounded-pill bg-muted text-icon-secondary" title={name}>
        <Icon icon={ProfileGlyph} size="sm" color="inherit" />
      </span>
    );
  }
  return <img src={url} alt="" aria-hidden="true" className="size-7 rounded-pill border border-border object-cover" title={name} />;
}

/** Clerk account surface retained as the first General settings group. */
export function AccountSettingsGroup(): React.JSX.Element {
  const { isLoaded, isSignedIn, user } = useUser();
  const { signOut } = useClerk();
  const { opening: openingProfile, openUserProfile } = useClerkAccountProfile();
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const signOutDevice = async (): Promise<void> => {
    if (signingOut) return;
    setSigningOut(true);
    setSignOutError(null);
    try {
      await signOutDesktopClerk(() => signOut(() => Promise.resolve()));
    } catch {
      setSignOutError("Couldn't remove your saved sign-in. Try signing out again.");
    } finally {
      setSigningOut(false);
    }
  };

  if (!isLoaded) {
    return <SettingsGroup title="Account" labelledBy="general-account-heading"><SettingsRowSkeleton count={1} hasAvatar={true} /></SettingsGroup>;
  }
  if (!isSignedIn || !user) {
    return (
      <SettingsGroup title="Account" labelledBy="general-account-heading">
        <SettingsEmpty title="You are not signed in." description="Sign in to sync your account across the Exec windows on this device." />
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
            {email && <SettingsStatus label={verified ? 'Verified' : 'Unverified'} tone={verified ? 'success' : 'attention'} />}
            <SettingsButton
              label="Manage account"
              busy={openingProfile}
              busyLabel="Opening..."
              onClick={() => {
                void openUserProfile().catch(() => {
                  showErrorToast("Couldn't open account settings right now. Try again.", 'account:profile');
                });
              }}
            />
          </>
        )}
      />
      <SettingsRow
        title="This device"
        description="Signing out closes your account here. Your local Projects and conversations stay on this device."
        control={<SettingsButton label={signingOut ? 'Signing out...' : 'Sign out'} variant="danger" disabled={signingOut} onClick={() => void signOutDevice()} />}
      />
      {signOutError && <SettingsError message={signOutError} onDismiss={() => setSignOutError(null)} />}
    </SettingsGroup>
  );
}
