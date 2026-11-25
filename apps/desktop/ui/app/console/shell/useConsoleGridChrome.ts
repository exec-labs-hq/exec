import { useLayoutEffect } from 'react';
import { railWidthProperty } from '../../../components/layout/rail-width.js';

interface ConsoleGridChromeOptions {
  activeThreadId: string | null;
  hasTabs?: boolean;
  leftRailWidth: number;
  rightRailWidth: number;
  rightPanel: boolean;
  route: string;
  sidebarOpen: boolean;
  /** A personal task chat whose title bar must carry the bot sidebar toggle keeps the full title strip. */
  taskActive?: boolean;
  /** A bot chat whose own header row carries the sidebar toggle: the title bar then behaves like it does over tabs. */
  botHeader?: boolean;
  /** Native fullscreen hides the traffic lights, which narrows the collapsed title bar. */
  fullscreen?: boolean;
}

/**
 * Keeps the static Console root grid in sync with the visible rails.
 *
 * Runs as a layout effect so the grid starts animating in the same frame as
 * the React commit that swaps the sidebar's content. A passive effect would
 * run after paint and show the new content in the old column width first.
 */
export function useConsoleGridChrome({
  activeThreadId,
  hasTabs = true,
  leftRailWidth,
  rightRailWidth,
  rightPanel,
  route,
  sidebarOpen,
  taskActive = false,
  botHeader = false,
  fullscreen = false,
}: ConsoleGridChromeOptions): void {
  useLayoutEffect(() => {
    const root = document.getElementById('root');
    if (!root) return;
    const showR = rightPanel && route === 'live' && activeThreadId !== null;
    root.dataset.rightpanel = showR ? 'on' : 'off';
    root.dataset.sidebar = sidebarOpen ? 'on' : 'off';
    // How much of the top row the title bar owns (see console.css):
    //   compact - workspace tabs own the row; the title bar spans the sidebar column only.
    //   sidebar - no tabs, but the open sidebar holds the window controls; pages start flush at the top.
    //   full    - a task chat, or a collapsed sidebar with no tabs, keeps the full-width strip.
    const liveThread = route === 'live' && activeThreadId !== null;
    const tabsOnTop = liveThread && (hasTabs || sidebarOpen);
    root.dataset.titlebar = taskActive ? 'full' : tabsOnTop || (botHeader && !sidebarOpen) ? 'compact' : sidebarOpen ? 'sidebar' : 'full';
    root.dataset.fullscreen = fullscreen ? 'on' : 'off';
  }, [activeThreadId, botHeader, fullscreen, hasTabs, rightPanel, route, sidebarOpen, taskActive]);
  useLayoutEffect(() => {
    document.getElementById('root')?.style.setProperty(railWidthProperty('left'), `${leftRailWidth}px`);
  }, [leftRailWidth]);
  useLayoutEffect(() => {
    document.getElementById('root')?.style.setProperty(railWidthProperty('right'), `${rightRailWidth}px`);
  }, [rightRailWidth]);
}
