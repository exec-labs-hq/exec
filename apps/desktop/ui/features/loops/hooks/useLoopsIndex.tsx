/** Shared personal Loops snapshot; the account epoch owns reads and event hints. */
import { createContext, useContext, type ReactNode } from 'react';
import type { LoopsContextValue } from '../model/runtime.js';
import { useOwnedLoopsIndex } from '../runtime/useOwnedLoopsIndex.js';

const LoopsContext = createContext<LoopsContextValue | null>(null);

export function LoopsProvider({ children, userId }: { children: ReactNode; userId: string | null }): React.JSX.Element {
  const value = useOwnedLoopsIndex(userId);
  return <LoopsContext.Provider value={value}>{children}</LoopsContext.Provider>;
}

export function useLoops(): LoopsContextValue {
  const value = useContext(LoopsContext);
  if (!value) throw new Error('useLoops must be used inside LoopsProvider');
  return value;
}
