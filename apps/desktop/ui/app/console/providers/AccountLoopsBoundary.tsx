import { useUser } from '@clerk/react';
import type { ReactNode } from 'react';
import { LoopsProvider } from '../../../features/loops/public.js';

/** Reads Clerk inside its provider and supplies the personal Loop snapshot owner. */
export function AccountLoopsBoundary({children}: {children: ReactNode}): React.JSX.Element {
  const {user} = useUser();
  return <LoopsProvider userId={user?.id ?? null}>{children}</LoopsProvider>;
}
