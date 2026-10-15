import { useEffect, useRef } from 'react';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { on } from '../../../platform/tauri/events.js';
import type { CanvasTabCommands } from '../model/contracts.js';

interface Options {
  activeThreadId: string | null;
  workspaceTabsRef: { current: WorkspaceTabsState };
  openCanvasTab: CanvasTabCommands['openCanvasTab'];
}

/**
 * An agent created or opened a canvas: show it beside the chat so the person watches it being built.
 * Only the thread on screen reacts, and a canvas that already has a tab is left alone, so a repeated
 * `canvas_open` never re-splits the layout or reloads a pane the person is looking at.
 */
export function useAgentOpenedCanvas(options: Options): void {
  const latest = useRef(options);
  latest.current = options;

  useEffect(() => {
    let mounted = true;
    let stop: (() => void) | undefined;
    void on('studio://agent-opened', ({ projectId, slug, threadId }) => {
      const { activeThreadId, workspaceTabsRef, openCanvasTab } = latest.current;
      if (threadId !== activeThreadId) return;
      const shown = workspaceTabsRef.current.tabs.some(
        (tab) => tab.kind === 'canvas' && tab.threadId === threadId && tab.projectId === projectId,
      );
      if (!shown) void openCanvasTab(slug, projectId);
    }).then((unlisten) => { if (mounted) stop = unlisten; else unlisten(); });
    return () => { mounted = false; stop?.(); };
  }, []);
}
