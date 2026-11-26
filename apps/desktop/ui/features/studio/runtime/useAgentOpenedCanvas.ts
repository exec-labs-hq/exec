import { useEffect, useRef } from 'react';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { on } from '../../../platform/tauri/events.js';
import type { CanvasTabCommands } from '../model/contracts.js';

interface Options {
  activeThreadId: string | null;
  allowReveal?: boolean;
  workspaceTabsRef: { current: WorkspaceTabsState };
  openCanvasTab: CanvasTabCommands['openCanvasTab'];
}

/**
 * An agent created or opened a canvas: show it beside the chat so the person watches it being built.
 * Only the thread on screen reacts, and a canvas that already has a tab is left alone, so a repeated
 * `canvas_open` or `video_open` never re-splits the layout or reloads a pane the person is looking at.
 */
export function useAgentOpenedCanvas(options: Options): void {
  const latest = useRef(options);
  latest.current = options;

  const { activeThreadId, allowReveal } = options;
  useEffect(() => {
    if (!activeThreadId || allowReveal === false) return;
    let mounted = true;
    let stop: (() => void) | undefined;
    const canReveal = () => mounted && latest.current.activeThreadId === activeThreadId
      && latest.current.allowReveal !== false;
    void on('studio://agent-opened', ({ projectId, slug, threadId, draft, surface }) => {
      if (threadId !== activeThreadId || !canReveal()) return;
      const { workspaceTabsRef, openCanvasTab } = latest.current;
      const shown = workspaceTabsRef.current.tabs.some(
        (tab) => tab.kind === 'canvas' && tab.threadId === threadId && tab.projectId === projectId,
      );
      if (!shown) void openCanvasTab(slug, projectId, canReveal, draft === true, surface);
    }).then((unlisten) => { if (mounted) stop = unlisten; else unlisten(); }, () => undefined);
    return () => { mounted = false; stop?.(); };
  }, [activeThreadId, allowReveal]);
}
