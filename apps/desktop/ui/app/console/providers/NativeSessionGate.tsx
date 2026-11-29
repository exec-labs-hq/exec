import { useUser } from '@clerk/react';
import type { ReactNode } from 'react';

/**
 * Holds the Console until Exec's local engine has the same signed-in person as this window.
 *
 * Why: the window knows who is signed in before the engine does. Every call made in that gap is
 * answered "signed out", so the whole Console opened with failed loads and an error toast.
 * How it fits: the session bridge reports the person it last published; children render only when
 * that is the person Clerk shows, and again only after any change of account.
 */
export function NativeSessionGate({ publishedUserId, children }: { publishedUserId: string | null; children: ReactNode }): React.JSX.Element | null {
  const { user } = useUser();
  if (!user || publishedUserId !== user.id) return null;
  return <>{children}</>;
}
