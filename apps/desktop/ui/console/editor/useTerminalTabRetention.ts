/**
 * A terminal lives as long as its tab, not as long as its view is mounted.
 *
 * ## The bug this exists to prevent
 *
 * Only the active workspace tab is rendered. So switching to another tab
 * unmounts `TerminalPane`, which released the session, which dropped the
 * reference count to zero, which made the owner close the native PTY:
 *
 * ```text
 *  select another tab
 *      -> TerminalPane unmounts
 *      -> owner.release()
 *      -> refs = 0
 *      -> reconcile closes the native PTY
 *      -> coming back starts a brand new CLI session
 * ```
 *
 * For a shell that is merely annoying. For a coding agent it destroys work: the
 * agent is mid-task, and glancing at a file kills it.
 *
 * This was previously masked rather than solved. `TerminalStrip` retained every
 * slot in the thread for as long as the right rail existed, so the reference
 * count never actually reached zero. Deleting the strip removed the thing that
 * was accidentally holding terminals alive, and exposed that view mounting had
 * been standing in for ownership all along.
 *
 * ## The fix
 *
 * Ownership belongs to the tab record. This hook reconciles the owner's retained
 * sessions against the set of open terminal tabs: a tab appearing retains, a tab
 * disappearing releases. `TerminalPane` still retains for its own mount, so a
 * visible terminal holds two references and a background one holds one. Neither
 * owner has to know about the other, and only closing the tab reaches zero.
 *
 * Keeping the pane's retain also removes an ordering hazard: React runs child
 * effects before parent effects, so the pane's `reveal` would otherwise fire
 * while the count was still zero and the owner would decline to start.
 */
import { useEffect, useRef } from 'react';

import { terminalOwner } from './TerminalPane.js';
import type { TerminalLaunch } from './terminal-sessions.js';

export interface RetainedTerminalTab {
  threadId: string;
  slotId: string;
  cwd: string;
  launch: TerminalLaunch;
}

const keyOf = (tab: RetainedTerminalTab): string => `${tab.threadId}\u0000${tab.slotId}`;

/**
 * Hold one reference per open terminal tab, for as long as it is open.
 *
 * `tabs` may be a fresh array every render; only the derived key set matters.
 */
export function useTerminalTabRetention(tabs: readonly RetainedTerminalTab[]): void {
  // What this hook currently holds. Not derived from props at render time,
  // because releasing has to be driven by what was actually retained, not by
  // what the latest render happens to show.
  const retained = useRef(new Map<string, RetainedTerminalTab>());

  useEffect(() => {
    const held = retained.current;
    const wanted = new Map(tabs.map((tab) => [keyOf(tab), tab]));

    for (const [key, tab] of wanted) {
      if (held.has(key)) continue;
      terminalOwner.retain(tab.threadId, tab.slotId, tab.cwd, tab.launch);
      held.set(key, tab);
    }

    for (const [key, tab] of [...held]) {
      if (wanted.has(key)) continue;
      terminalOwner.release(tab.threadId, tab.slotId);
      held.delete(key);
    }
  }, [tabs]);

  useEffect(() => {
    const held = retained.current;
    return () => {
      // The console is going away. Release everything so the owner can run its
      // ordinary bounded teardown rather than leaving orphaned PTYs behind.
      for (const tab of held.values()) terminalOwner.release(tab.threadId, tab.slotId);
      held.clear();
    };
  }, []);
}
