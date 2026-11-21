import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from 'react';

import type { WorkspaceTab, WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { on } from '../../../platform/tauri/events.js';
import { studioPopoutOpen, studioPopoutRequestReturn } from '../../../platform/tauri/studio/popout.js';
import { adoptTerminalHandoff, captureTerminalHandoff, keepTerminalOnRelease } from '../../terminal/public.js';
import {
  clearStaleStashes, clearStash, encodeTabWindowPayload, isGenericDetachable, newDetachKey, readStash, writeStash,
} from './model.js';

interface Options {
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
  workspaceTabsRef: { current: WorkspaceTabsState };
  workspaceTabsByThreadRef?: { current: Record<string, WorkspaceTabsState> };
  updateThreadTabs?: (threadId: string, update: (state: WorkspaceTabsState) => WorkspaceTabsState) => void;
  /** The tabs currently shown. A return that arrives while its tab is not shown is applied when it is. */
  tabs: readonly WorkspaceTab[];
  worktreePath: string | null;
  onError: (message: string) => void;
}

export const DETACH_FAILED = 'This tab could not be opened in a new window. Try again.';
export const RETURN_FAILED = 'This tab could not be brought back. Try again.';
export const TERMINAL_NOT_RUNNING = 'This terminal is not running. Open it first, then try again.';

/**
 * What a tab window can change comes home with it: documents' content, a chat's name and model.
 * A terminal's live state is its process, which travels separately.
 */
const MERGED_KINDS: ReadonlySet<string> = new Set(['markdown', 'edit', 'diff', 'chat', 'artifact']);

let swept = false;
/** One sweep per window, so a host mounting later never wipes another host's live stash. */
function sweepOnce(): void {
  if (swept) return;
  swept = true;
  clearStaleStashes();
}

/** Test seam: forget that this window already swept. */
export function resetSweepForTests(): void {
  swept = false;
}

function mark(tabId: string, key: string) {
  return (state: WorkspaceTabsState): WorkspaceTabsState => ({
    ...state,
    tabs: state.tabs.map((tab) => (tab.id === tabId ? { ...tab, detachedWindow: key } as WorkspaceTab : tab)),
  });
}

/** Clears the mark and, for documents, takes back what the window changed. */
function settle(key: string, returned: WorkspaceTab | undefined, rejoinTerminal: boolean) {
  return (state: WorkspaceTabsState): WorkspaceTabsState => ({
    ...state,
    tabs: state.tabs.map((tab) => {
      if (tab.detachedWindow !== key) return tab;
      const { detachedWindow: _gone, ...rest } = tab;
      // Join the process now, shown or not, so the output it prints meanwhile is not left behind.
      if (rejoinTerminal && tab.kind === 'terminal') return { ...rest, startOnRetain: true } as WorkspaceTab;
      if (!returned || returned.kind !== tab.kind || !MERGED_KINDS.has(tab.kind)) return rest as WorkspaceTab;
      const { detachedWindow: _stale, ...fields } = returned;
      return { ...rest, ...fields, id: tab.id, pinned: tab.pinned, unpinnedIndex: tab.unpinnedIndex } as WorkspaceTab;
    }),
  });
}

/**
 * Console side of a tab window for chats, terminals, files, documents, diffs, outputs and artifacts.
 *
 * The tab is handed over through a same-origin stash and its pane shows "open in a separate window"
 * meanwhile. A window returns by event; the owner that holds the tab merges the window's last document
 * state and clears the mark. A return for a tab that is not on screen (another thread is active) waits
 * until it is, so nothing the window changed is dropped.
 */
export function useTabDetachHost(options: Options) {
  const latest = useRef(options);
  latest.current = options;
  const returned = useRef(new Set<string>());
  const moving = useRef(new Set<string>());

  const applyReturns = useCallback((): void => {
    if (returned.current.size === 0) return;
    const { workspaceTabsRef, workspaceTabsByThreadRef, updateThreadTabs, setWorkspaceTabs } = latest.current;
    for (const key of [...returned.current]) {
      const activeOwner = workspaceTabsRef.current.tabs.find((tab) => tab.detachedWindow === key);
      const bgEntry = activeOwner ? undefined : Object.entries(workspaceTabsByThreadRef?.current ?? {})
        .find(([, state]) => state.tabs.some((tab) => tab.detachedWindow === key));
      const owner = activeOwner ?? bgEntry?.[1].tabs.find((tab) => tab.detachedWindow === key);
      if (!owner) continue;
      returned.current.delete(key);
      const stash = readStash(key);
      clearStash(key);
      // Before the tab is shown again: its view must find the process waiting, not start another.
      const handoff = owner.kind === 'terminal' ? stash?.terminal : undefined;
      if (owner.kind === 'terminal' && handoff) adoptTerminalHandoff(owner.threadId, owner.slotId, handoff);
      const next = settle(key, stash?.tab, handoff !== undefined);
      if (activeOwner) setWorkspaceTabs(next);
      else if (bgEntry && updateThreadTabs) updateThreadTabs(bgEntry[0], next);
      else if (bgEntry && workspaceTabsByThreadRef) workspaceTabsByThreadRef.current[bgEntry[0]] = next(bgEntry[1]);
    }
  }, []);

  useEffect(() => {
    sweepOnce();
    let mounted = true;
    let stop: (() => void) | null = null;
    // Every host hears every window; a host acts only on keys whose tab it holds.
    void on('studio://popout-returned', ({ tabId: key }) => {
      returned.current.add(key);
      applyReturns();
    }).then((off) => { if (mounted) stop = off; else off(); });
    return () => { mounted = false; stop?.(); };
  }, [applyReturns]);

  // A tab that comes back on screen picks up a return that arrived while it was away.
  useEffect(() => { applyReturns(); }, [options.tabs, applyReturns]);

  const detachTab = useCallback(async (tabId: string): Promise<void> => {
    const { workspaceTabsRef, setWorkspaceTabs, onError, worktreePath } = latest.current;
    const tab = workspaceTabsRef.current.tabs.find((item) => item.id === tabId);
    if (!tab || !isGenericDetachable(tab) || moving.current.has(tabId)) return;
    moving.current.add(tabId);
    const key = newDetachKey();
    try {
      // A terminal is its running process: with none to hand over there is nothing to show in a window.
      const terminal = tab.kind === 'terminal' ? await captureTerminalHandoff(tab.threadId, tab.slotId) : undefined;
      if (terminal === null) {
        onError(TERMINAL_NOT_RUNNING);
        return;
      }
      try {
        writeStash(key, { tab, worktreePath, ...(terminal ? { terminal } : {}) });
      } catch {
        onError(DETACH_FAILED);
        return;
      }
      // Open first: if the window cannot open, the tab was never touched and there is nothing to undo.
      try {
        await studioPopoutOpen(key, encodeTabWindowPayload(key, tab.title));
      } catch {
        clearStash(key);
        onError(DETACH_FAILED);
        return;
      }
      // Set before the mark releases the console's views, so the process is detached rather than ended.
      if (tab.kind === 'terminal') keepTerminalOnRelease(tab.threadId, tab.slotId);
      // The window now owns the tab; unmounting its pane here means it never renders in two windows.
      if (workspaceTabsRef.current.tabs.some((item) => item.id === tabId)) {
        setWorkspaceTabs(mark(tabId, key));
      } else {
        const { workspaceTabsByThreadRef, updateThreadTabs } = latest.current;
        const bg = Object.entries(workspaceTabsByThreadRef?.current ?? {})
          .find(([, state]) => state.tabs.some((item) => item.id === tabId));
        if (bg && updateThreadTabs) updateThreadTabs(bg[0], mark(tabId, key));
        else if (bg && workspaceTabsByThreadRef) workspaceTabsByThreadRef.current[bg[0]] = mark(tabId, key)(bg[1]);
      }
    } finally {
      moving.current.delete(tabId);
    }
  }, []);

  const returnTab = useCallback(async (key: string): Promise<void> => {
    try {
      await studioPopoutRequestReturn(key);
    } catch {
      latest.current.onError(RETURN_FAILED);
    }
  }, []);

  return { detachTab, returnTab };
}
