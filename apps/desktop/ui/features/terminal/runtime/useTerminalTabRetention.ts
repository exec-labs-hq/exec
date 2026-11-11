import { useLayoutEffect, useRef } from 'react';

import type { TerminalLaunch } from './session-owner/contracts.js';
import { terminalOwner, terminalViewRecord } from './terminalRuntime.js';

export interface RetainedTerminalTab {
  threadId: string;
  slotId: string;
  cwd: string;
  launch: TerminalLaunch;
  startOnRetain?: true;
}

const keyOf = (tab: RetainedTerminalTab): string => `${tab.threadId}\u0000${tab.slotId}`;

/** Holds one lifecycle reference for each open terminal tab. */
export function useTerminalTabRetention(tabs: readonly RetainedTerminalTab[]): void {
  const retained = useRef(new Map<string, RetainedTerminalTab>());
  useLayoutEffect(() => {
    const held = retained.current;
    const wanted = new Map(tabs.map((tab) => [keyOf(tab), tab]));
    for (const [key, tab] of wanted) {
      if (held.has(key)) continue;
      terminalOwner.retain(tab.threadId, tab.slotId, tab.cwd, tab.launch);
      held.set(key, tab);
      if (tab.startOnRetain) {
        const record = terminalViewRecord(tab.threadId, tab.slotId);
        terminalOwner.setDataHandler(tab.threadId, tab.slotId, tab.cwd, data => record.term.write(data), tab.launch);
        void terminalOwner.reveal(tab.threadId, tab.slotId, tab.cwd, tab.launch);
      }
    }
    for (const [key, tab] of [...held]) {
      if (wanted.has(key)) continue;
      terminalOwner.release(tab.threadId, tab.slotId);
      held.delete(key);
    }
  }, [tabs]);
  useLayoutEffect(() => () => {
    const held = retained.current;
    for (const tab of held.values()) terminalOwner.release(tab.threadId, tab.slotId);
    held.clear();
  }, []);
}
