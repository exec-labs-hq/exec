import { useEffect } from 'react';

interface ConsoleGridChromeOptions {
  activeThreadId: string | null;
  rightPanel: boolean;
  rightWidth: number;
  route: string;
  sidebarOpen: boolean;
  sidebarWidth: number;
}

/** Keeps the static Console root grid in sync with the visible rails. */
export function useConsoleGridChrome({
  activeThreadId,
  rightPanel,
  rightWidth,
  route,
  sidebarOpen,
  sidebarWidth,
}: ConsoleGridChromeOptions): void {
  useEffect(() => {
    const root = document.getElementById('root');
    if (!root) return;
    const showR = rightPanel && route === 'live' && activeThreadId !== null;
    root.dataset.rightpanel = showR ? 'on' : 'off';
    root.dataset.sidebar = sidebarOpen ? 'on' : 'off';
    if (sidebarOpen) root.style.setProperty('--col-side', `${sidebarWidth}px`);
    else root.style.removeProperty('--col-side');
    if (showR) root.style.setProperty('--col-right', `${rightWidth}px`);
    else root.style.removeProperty('--col-right');
  }, [activeThreadId, rightPanel, route, sidebarOpen, sidebarWidth, rightWidth]);
}
