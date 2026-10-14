import { useCallback, useEffect, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import { BackGlyph } from '../../../components/icons/index.js';
import type { BrowserWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import { browserReattach } from '../../../platform/tauri/browser.js';
import {
  isWindowFullscreen,
  onWindowResized,
  startWindowDragging,
  toggleWindowMaximize,
} from '../../../platform/tauri/window.js';
import { BrowserView } from './BrowserView.js';

interface StandaloneBrowserAppProps {
  /** The workspace tab's webview label; the page is moved here, not reloaded. */
  webviewLabel: string;
  initialUrl: string;
}

/**
 * Standalone Exec Browser window face.
 *
 * Hosts a workspace browser tab's own webview, moved here unchanged, under a
 * title bar matching the console. Back (or the window's close button) moves
 * the page back into its workspace pane.
 */
export function StandaloneBrowserApp({
  webviewLabel,
  initialUrl,
}: StandaloneBrowserAppProps): React.JSX.Element {
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [tab] = useState<BrowserWorkspaceTab>(() => ({
    id: `standalone-${webviewLabel}`,
    kind: 'browser',
    title: initialUrl || 'about:blank',
    url: initialUrl || 'about:blank',
    webviewLabel,
  }));

  useEffect(() => {
    void isWindowFullscreen().then(setIsFullscreen);
    const unlisten = onWindowResized(() => {
      void isWindowFullscreen().then(setIsFullscreen);
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  const handleMouseDown = useCallback((event: React.MouseEvent<HTMLElement>): void => {
    if (event.button !== 0) return;
    if (event.detail === 2) {
      void toggleWindowMaximize();
    } else {
      void startWindowDragging();
    }
  }, []);

  const handleReturnToWorkspace = useCallback((): void => {
    void browserReattach(webviewLabel).catch((err) => {
      console.error('[browser] failed to return to workspace:', err);
    });
  }, [webviewLabel]);

  return (
    <>
      {/* Top Title Bar matching ConsoleTitleBar geometry and styling */}
      <header
        data-tauri-drag-region
        onMouseDown={handleMouseDown}
        onDoubleClick={toggleWindowMaximize}
        className={
          'win-nav fixed inset-x-0 top-0 z-[80] flex h-9 items-center border-b border-border bg-sidebar/95 pr-2 backdrop-blur-xl select-none ' +
          (isFullscreen ? 'pl-2' : 'pl-[80px]')
        }
      >
        <div className="flex items-center gap-1">
          <Tooltip content="Return to workspace" hasHoverIndication={false}>
            <button
              type="button"
              className="flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground"
              aria-label="Return to workspace"
              onClick={handleReturnToWorkspace}
            >
              <Icon icon={BackGlyph} size="sm" color="inherit" />
            </button>
          </Tooltip>
        </div>

        {/* Centered Window Title in the exact same position as ConsoleTitleBar */}
        <div className="pointer-events-none absolute left-1/2 z-10 max-w-[44vw] -translate-x-1/2 truncate text-center text-[12px] font-medium text-muted-foreground">
          Exec Browser
        </div>
      </header>

      {/* #root is the console's three-column grid; span every column so the
          page fills the window. padding-top: 36px comes from console.css. */}
      <main className="col-span-full flex h-full w-full min-h-0 flex-col overflow-hidden bg-background">
        <BrowserView tab={tab} isStandalone />
      </main>
    </>
  );
}

