import { useMemo, type MutableRefObject } from 'react';

import { MAX_RETAINED_TERMINALS } from '../../../entities/workspace-tab/model/limits.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import {
  useTerminalTabRetention,
  type RetainedTerminalTab,
} from './useTerminalTabRetention.js';

interface UseRetainedTerminalTabsOptions {
  activeThreadId: string | null;
  backgroundRevision?: number;
  workspaceTabs: WorkspaceTabsState;
  workspaceTabsByThreadRef: MutableRefObject<Record<string, WorkspaceTabsState>>;
}

/**
 * Keeps open terminal tabs alive while their views are unmounted.
 *
 * A tab shown in its own window is not held here: that window owns the process meanwhile.
 * Open agent tabs own their process until explicitly closed or archived. A delegated worker is the
 * exception: its run supervises the process, so closing its tab only detaches the view.
 * Ordinary shells keep the existing bounded background retention policy.
 */
export function useRetainedTerminalTabs({
  activeThreadId,
  backgroundRevision,
  workspaceTabs,
  workspaceTabsByThreadRef,
}: UseRetainedTerminalTabsOptions): void {
  const retainedTabs = useMemo(() => {
    const activeTerminals: RetainedTerminalTab[] = [];
    const seen = new Set<string>();

    for (const tab of workspaceTabs.tabs) {
      if (tab.kind !== 'terminal' || tab.pausedByArchive || tab.detachedWindow) continue;
      const key = `${tab.threadId}:${tab.slotId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      activeTerminals.push({
        threadId: tab.threadId,
        slotId: tab.slotId,
        cwd: tab.cwd,
        launch: tab.launch,
        startOnRetain: tab.startOnRetain,
      });
    }

    const backgroundTerminals: RetainedTerminalTab[] = [];
    for (const [threadId, threadTabs] of Object.entries(workspaceTabsByThreadRef.current)) {
      if (threadId === activeThreadId) continue;
      for (const tab of threadTabs.tabs) {
        if (tab.kind !== 'terminal' || tab.pausedByArchive || tab.detachedWindow) continue;
        const key = `${tab.threadId}:${tab.slotId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        backgroundTerminals.push({
          threadId: tab.threadId,
          slotId: tab.slotId,
          cwd: tab.cwd,
          launch: tab.launch,
          startOnRetain: tab.startOnRetain,
        });
      }
    }

    const agents = [...activeTerminals, ...backgroundTerminals].filter(
      (tab) => tab.launch.kind !== 'shell',
    );
    const activeShells = activeTerminals.filter((tab) => tab.launch.kind === 'shell');
    const backgroundShells = backgroundTerminals.filter((tab) => tab.launch.kind === 'shell');
    const cappedActive = activeShells.slice(-MAX_RETAINED_TERMINALS);
    const remainingSlots = MAX_RETAINED_TERMINALS - cappedActive.length;
    const cappedBackground = remainingSlots > 0 ? backgroundShells.slice(-remainingSlots) : [];
    return [...agents, ...cappedActive, ...cappedBackground];
  }, [workspaceTabs.tabs, activeThreadId, backgroundRevision]);

  useTerminalTabRetention(retainedTabs);
}
