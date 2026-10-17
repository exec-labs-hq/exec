import { useLayoutEffect } from 'react';

interface ConsoleGridChromeOptions {
  activeThreadId: string | null;
  rightPanel: boolean;
  rightWidth: number;
  route: string;
  sidebarOpen: boolean;
  sidebarWidth: number;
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
  rightPanel,
  rightWidth,
  route,
  sidebarOpen,
  sidebarWidth,
}: ConsoleGridChromeOptions): void {
  useLayoutEffect(() => {
    const root = document.getElementById('root');
    if (!root) return;
    const showR = rightPanel && route === 'live' && activeThreadId !== null;
    root.dataset.rightpanel = showR ? 'on' : 'off';
    root.dataset.sidebar = sidebarOpen ? 'on' : 'off';
    // Rail widths are always published; console.css decides which column uses
    // them, so a closing rail keeps its content width while the column animates.
    root.style.setProperty('--sidebar-width', `${sidebarWidth}px`);
    root.style.setProperty('--right-width', `${rightWidth}px`);
  }, [activeThreadId, rightPanel, route, sidebarOpen, sidebarWidth, rightWidth]);
}
