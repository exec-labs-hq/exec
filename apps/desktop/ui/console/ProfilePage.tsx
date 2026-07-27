/**
 * Profile page — the account surface behind the sidebar avatar row.
 * Renders the signed-in user from the API (GET /v1/me): avatar, name, email,
 * plan, and account detail rows, plus sign-out. Data flow: useAuthView() gives
 * the cached user for an instant first paint (no spinner flash on a warm
 * session), then fetchMe() pulls the authoritative record from the backend and
 * republishes auth:changed so every window converges on the same truth.
 * Why here: Settings lives in the top bar; this page is purely the account.
 */
import { useEffect, useState } from 'react';
import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Button } from '@astryxdesign/core/Button';
import { useAuthView } from '../shared/auth/AuthPanel.js';
import { fetchMe, logoutAuth } from '../shared/ipc.js';
import type { PublicUser } from '../shared/events.js';
import { PAGE_TITLE } from './Pages.js';

/** First letter of the best available name — the avatar fallback glyph. */
function initialOf(user: PublicUser): string {
  const source = user.display_name || user.given_name || user.email || '?';
  return source.trim().charAt(0).toUpperCase() || '?';
}

/** One label/value detail row inside the account card. */
function DetailRow({
  label,
  value,
  trailing,
}: {
  label: string;
  value: string;
  trailing?: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="flex items-center gap-4 px-4 py-3">
      <div className="flex min-w-0 flex-col">
        <span className="text-[12.5px] text-muted-foreground">{label}</span>
        <span className="truncate text-[14px] text-foreground">{value || '—'}</span>
      </div>
      {trailing && <div className="ml-auto shrink-0">{trailing}</div>}
    </div>
  );
}

export function ProfilePage(): React.JSX.Element {
  const view = useAuthView();
  // Cached user paints instantly; the API record replaces it once it lands.
  const [user, setUser] = useState<PublicUser | null>(view.user);
  const [error, setError] = useState<string | null>(null);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  // Adopt the cached user whenever auth:changed carries a newer one.
  useEffect(() => {
    if (view.user) setUser(view.user);
  }, [view.user]);

  // Pull the authoritative profile from the backend on mount.
  useEffect(() => {
    let live = true;
    void fetchMe()
      .then((fresh) => {
        if (live) {
          setUser(fresh);
          setError(null);
        }
      })
      .catch(() => {
        if (live) setError('Could not refresh your profile.');
      });
    return () => {
      live = false;
    };
  }, []);

  if (!user) {
    return (
      <>
        <h1 className={PAGE_TITLE}>Profile</h1>
        <p className="text-[13px] text-muted-foreground">
          {view.phase === 'signed_out'
            ? 'Sign in to view your account.'
            : 'Loading your account…'}
        </p>
      </>
    );
  }

  const name = user.display_name || [user.given_name, user.family_name].filter(Boolean).join(' ');

  const signOut = async (): Promise<void> => {
    setSigningOut(true);
    setSignOutError(null);
    try {
      await logoutAuth();
      // auth:changed switches the Exec Console root to the signed-out screen. Keep the
      // dialog mounted until that authoritative event arrives.
    } catch {
      setSigningOut(false);
      setSignOutError('Could not sign out. Please try again.');
    }
  };

  return (
    <>
      <h1 className={PAGE_TITLE}>Profile</h1>

      {/* Account header — avatar + name/email + plan (screenshot parity). */}
      <div className="mb-8 flex items-center gap-4">
        {user.avatar_url ? (
          <img
            src={user.avatar_url}
            alt=""
            className="h-14 w-14 shrink-0 rounded-full object-cover"
          />
        ) : (
          <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-profile-avatar text-[22px] font-semibold text-white">
            {initialOf(user)}
          </span>
        )}
        <div className="flex min-w-0 flex-col">
          <span className="truncate text-[17px] font-medium text-foreground">
            {name || user.email}
          </span>
          <span className="truncate text-[13.5px] text-muted-foreground">{user.email}</span>
          <span className="mt-0.5 text-[13px] text-muted-foreground">Free Plan</span>
        </div>
      </div>

      {/* Account details — one card, edge-to-edge rows. */}
      <h2 className="mb-2 text-[12.5px] font-medium uppercase tracking-[0.06em] text-muted-foreground">
        Account
      </h2>
      <div className="flex flex-col divide-y divide-border overflow-hidden rounded-card border border-border">
        <DetailRow
          label="Email"
          value={user.email}
          trailing={
            <span
              className={
                'rounded-full px-2 py-0.5 text-[11.5px] font-medium ' +
                (user.email_verified
                  ? 'bg-success/15 text-success'
                  : 'bg-muted text-muted-foreground')
              }
            >
              {user.email_verified ? 'Verified' : 'Unverified'}
            </span>
          }
        />
        <DetailRow label="Name" value={name} />
        <DetailRow label="Locale" value={user.locale} />
      </div>

      {error && (
        <p className="mt-3 text-[12.5px] text-danger" role="status">
          {error}
        </p>
      )}

      {/* Sign out. */}
      <div className="mt-8">
        <Button
          label="Sign out"
          variant="destructive"
          size="md"
          onClick={() => {
            setSignOutError(null);
            setConfirmSignOut(true);
          }}
        />
        {signOutError && (
          <p className="mt-3 text-[12.5px] text-danger" role="alert">
            {signOutError}
          </p>
        )}
      </div>

      <AlertDialog
        isOpen={confirmSignOut}
        onOpenChange={(open) => {
          if (!signingOut) setConfirmSignOut(open);
        }}
        title="Sign out of Exec?"
        description="You’ll need to sign in again to use your account and synced workspace data."
        actionLabel="Sign out"
        cancelLabel="Cancel"
        actionVariant="destructive"
        isActionLoading={signingOut}
        onAction={() => void signOut()}
        width={420}
      />
    </>
  );
}
