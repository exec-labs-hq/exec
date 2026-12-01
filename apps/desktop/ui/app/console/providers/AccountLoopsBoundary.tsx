import type { ReactNode } from 'react';
import { LoopsProvider } from '../../../features/loops/public.js';
import { useAppUser } from '../../../platform/auth/useAppUser.js';

/** Reads the active user identity and supplies the personal Loop snapshot owner. */
export function AccountLoopsBoundary({children}: {children: ReactNode}): React.JSX.Element {
  const {user} = useAppUser();
  return <LoopsProvider userId={user?.id ?? null}>{children}</LoopsProvider>;
}
