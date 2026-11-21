import { useLayoutEffect, useState } from 'react';

import { adoptTerminalHandoff } from '../../terminal/public.js';
import type { DetachedTabStash } from './model.js';

/**
 * Hands a terminal's running process to this window before its view mounts.
 * True once it is safe to render the tab; a view that mounted first would start a second process.
 */
export function useAdoptedTerminal(stash: DetachedTabStash | null): boolean {
  const [ready, setReady] = useState(!stash?.terminal);
  useLayoutEffect(() => {
    if (stash?.tab.kind === 'terminal' && stash.terminal) {
      adoptTerminalHandoff(stash.tab.threadId, stash.tab.slotId, stash.terminal);
    }
    setReady(true);
  }, [stash]);
  return ready;
}
